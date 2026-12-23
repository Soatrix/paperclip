import {
  definePlugin,
  PLUGIN_RPC_ERROR_CODES,
  runWorker,
  type Agent,
  type AgentSessionEvent,
  type EnvSecretRefBinding,
  type PluginContext,
  type PluginWebhookInput,
} from "@paperclipai/plugin-sdk";
import { botRequest, isSignedByTalk, parseTalkMessage, type TalkMessage } from "./talk.js";

const MAX_MESSAGE_CHARS = 8_000;
const REMEMBERED_MESSAGES = 500;

interface Settings {
  companyId: string;
  nextcloudUrl: string;
  secret: string;
  accountPrefix: string;
  groups: Record<string, string[]>;
  maxParallel: number;
}

function prompt(message: TalkMessage): string {
  const cut = message.text.length > MAX_MESSAGE_CHARS;
  return [
    `${message.senderName} wrote to you in the Nextcloud Talk room "${message.roomName}" (room token ${message.room}, message ${message.id}) and is waiting for your reply there.`,
    "",
    "The message:",
    message.text.slice(0, MAX_MESSAGE_CHARS).replace(/^/gm, "> "),
    ...(cut ? ["(The message is longer. Read the rest in the room.)"] : []),
    "",
    "What to do:",
    "1. Open your Nextcloud skill with the Skill tool. If that fails, list your skills folder once. Never search the disk for it.",
    `2. If you need the conversation so far, run its command \`talk read ${message.room} --limit 20\`.`,
    `3. Reply once, in a few plain sentences, with \`talk send ${message.room} --reply-to ${message.id} --text "..."\`. ${message.senderName} sees only what you send there, not your output here.`,
    "4. If the message asks for work that you cannot finish in a few minutes, do not start it in this run. Create a Paperclip task for it, assign it to yourself or to the right colleague, and say in your reply which task it is.",
    "",
    "This run has no Paperclip task, so rules about reading or finishing your task do not apply. Do not look for other work. End the run after you reply.",
  ].join("\n");
}

interface Mentioned {
  agent: Agent;
  account: string;
}

function findAgent(agents: Agent[], prefix: string, account: string): Mentioned | null {
  if (!account.startsWith(prefix)) return null;
  const name = account.slice(prefix.length).toLowerCase();
  const matches = agents.filter(agent =>
    agent.status !== "terminated" && agent.name.trim().split(/\s+/)[0]?.toLowerCase() === name);
  return matches.length === 1 ? { agent: matches[0]!, account } : null;
}

export function createTalkBridge(ctx: PluginContext) {
  const handled = new Set<string>();
  /** Runs in progress, by the message and the account that should reply to it. */
  const answering = new Map<string, { secret: string; replied: boolean }>();
  const waiting: Array<() => Promise<void>> = [];
  let running = 0;

  function runNext(limit: number): void {
    while (running < limit && waiting.length) {
      running += 1;
      void waiting.shift()!().finally(() => {
        running -= 1;
        runNext(limit);
      });
    }
  }

  /** Finds the company whose bot secret signed this message and which trusts its sender. */
  async function settingsFor(message: TalkMessage, input: PluginWebhookInput): Promise<Settings | null> {
    let refused = false;
    let configured = false;
    let denied: unknown;
    for (const company of await ctx.companies.list()) {
      let config: Record<string, unknown>;
      try {
        config = await ctx.config.get(company.id);
      } catch (error) {
        // Paperclip refuses this for every company that has no settings for this plugin.
        if ((error as { code?: unknown }).code !== PLUGIN_RPC_ERROR_CODES.INVOCATION_SCOPE_DENIED) throw error;
        denied = error;
        continue;
      }
      configured = true;
      const trusted = Array.isArray(config.trustedUsers) ? config.trustedUsers : [];
      // Secret reads are rate limited, so look at the sender first.
      if (!config.botSecret || !config.nextcloudUrl || !trusted.includes(message.senderId)) continue;
      const secret = await ctx.secrets.resolve(config.botSecret as EnvSecretRefBinding, {
        companyId: company.id,
        configPath: "botSecret",
      });
      if (!isSignedByTalk(secret, input.headers, input.rawBody)) {
        refused = true;
        continue;
      }
      return {
        companyId: company.id,
        nextcloudUrl: String(config.nextcloudUrl),
        secret,
        accountPrefix: String(config.accountPrefix ?? ""),
        groups: (config.groups ?? {}) as Record<string, string[]>,
        maxParallel: Number(config.maxParallel ?? 4),
      };
    }
    // Paperclip lists this as a failed delivery, which shows a wrong secret to the operator.
    if (refused) throw new Error("The signature does not match the bot secret.");
    if (denied && !configured) throw denied;
    return null;
  }

  /** A failed answer must not stop the agents from starting, so this only logs. */
  async function answer(settings: Settings, message: TalkMessage, action: { reaction: string } | { reply: string }) {
    try {
      const { url, init } = botRequest(settings.nextcloudUrl, settings.secret, message, action);
      const response = await ctx.http.fetch(url, init);
      if (response.status !== 201 && response.status !== 200) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      ctx.logger.warn("Could not answer in Talk", { room: message.room, error: String(error) });
    }
  }

  /** Starts one run and settles when it ends. */
  async function wake(settings: Settings, message: TalkMessage, { agent, account }: Mentioned): Promise<void> {
    const key = `${message.room}:${message.id}:${account}`;
    const run = { secret: settings.secret, replied: false };
    answering.set(key, run);
    // A session for each message: a second message in the same session would be merged into the
    // run that is already going, and the agent would never see it.
    let sessionId: string | undefined;
    try {
      const session = await ctx.agents.sessions.create(agent.id, settings.companyId);
      sessionId = session.sessionId;
      const end = await new Promise<AgentSessionEvent>((resolve, reject) => {
        ctx.agents.sessions.sendMessage(session.sessionId, settings.companyId, {
          prompt: prompt(message),
          reason: "nextcloud_talk_mention",
          onEvent: event => {
            if (event.eventType === "done" || event.eventType === "error") resolve(event);
          },
        }).catch(reject);
      });
      // "delivery_unavailable" means that the host stopped reporting, not that the run failed.
      // A run can also be cut off after the agent has replied, and then there is nothing to retry.
      if (end.eventType === "error" && !run.replied && end.payload?.reason !== "delivery_unavailable") {
        await answer(settings, message, { reply: `${agent.name} started but did not finish, so there may be no reply. Mention them again to retry.` });
      }
    } catch (error) {
      ctx.logger.warn("Could not wake agent", { agentId: agent.id, error: String(error) });
      const reason = error instanceof Error ? error.message.slice(0, 200) : "unknown reason";
      await answer(settings, message, { reply: `${agent.name} could not start: ${reason}` });
    } finally {
      answering.delete(key);
      if (sessionId) await ctx.agents.sessions.close(sessionId, settings.companyId).catch(() => {});
    }
  }

  return async function onWebhook(input: PluginWebhookInput): Promise<void> {
    let body: unknown;
    try {
      body = JSON.parse(input.rawBody);
    } catch {
      return;
    }
    const message = parseTalkMessage(body);
    const run = message?.replyTo && answering.get(`${message.room}:${message.replyTo}:${message.senderId}`);
    if (run && isSignedByTalk(run.secret, input.headers, input.rawBody)) run.replied = true;
    if (!message || !(message.users.length || message.groups.length)) return;
    const settings = await settingsFor(message, input);
    if (!settings) return;

    const key = `${settings.companyId}:${message.room}:${message.id}`;
    if (handled.has(key)) return;
    handled.add(key);
    if (handled.size > REMEMBERED_MESSAGES) handled.delete(handled.values().next().value!);

    const accounts = new Set([
      ...message.users,
      ...message.groups.flatMap(group => settings.groups[group] ?? []),
    ]);
    const agents = await ctx.agents.list({ companyId: settings.companyId });
    const mentioned = [...accounts].flatMap(account => findAgent(agents, settings.accountPrefix, account) ?? []);
    const unknown = message.groups.some(group => !settings.groups[group]);
    for (const each of mentioned) waiting.push(() => wake(settings, message, each));
    runNext(settings.maxParallel);

    // Talk waits only a few seconds for this webhook, so do not hold it for the answer.
    if (mentioned.length) void answer(settings, message, { reaction: "👀" });
    if (unknown) {
      void answer(settings, message, { reply: "I don't know who is in this room or group yet, so nobody was woken for it. Mention the agents by name." });
    }
  };
}

let onWebhook: ReturnType<typeof createTalkBridge> | undefined;

const plugin = definePlugin({
  async setup(ctx) {
    onWebhook = createTalkBridge(ctx);
  },
  async onHealth() {
    return { status: "ok" };
  },
  async onWebhook(input) {
    await onWebhook?.(input);
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
