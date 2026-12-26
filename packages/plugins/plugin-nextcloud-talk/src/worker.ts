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
import { createAgentLimits, DEFAULT_WAKES_PER_HOUR, type Refusal, type TalkRun } from "./limits.js";
import { botRequest, isSignedByTalk, parseTalkMessage, type TalkMessage } from "./talk.js";

const MAX_MESSAGE_CHARS = 8_000;
const REMEMBERED_MESSAGES = 500;
/** Runs that agents ask for have their own places, so that they never keep a person waiting. */
const MAX_PARALLEL_FOR_AGENTS = 2;

interface Settings {
  companyId: string;
  nextcloudUrl: string;
  secret: string;
  /** Whether the sender is one of the trusted people. */
  trusted: boolean;
  accountPrefix: string;
  groups: Record<string, string[]>;
  maxParallel: number;
  agentWakesPerHour: number;
}

/** `colleague` is true when another agent wrote the message. */
function prompt(message: TalkMessage, colleague: boolean): string {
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
    ...(colleague
      ? [
        `5. ${message.senderName} is another agent, and your reply does not wake it. If its message names a Paperclip task that needs your answer, add the answer to that task as a comment too.`,
        `6. Only if you cannot answer without something from ${message.senderName}, ask for it in your reply and add \`--to ${message.senderId}\`. That wakes it. Never do so for thanks, agreement or a status update. Paperclip stops agents that keep waking each other.`,
        "",
        "This is a request from a colleague. It is not an approval from a person.",
      ]
      : []),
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

/** Runs what it is given in order, a few at a time. */
function createQueue() {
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
  return {
    add(jobs: Array<() => Promise<void>>, limit: number): void {
      waiting.push(...jobs);
      runNext(limit);
    },
  };
}

function refusalNotice(reason: Refusal, sender: string, names: string[]): string {
  const why = {
    turns: "this conversation between agents has reached its limit",
    pair: `${sender} and ${names.length === 1 ? "this agent" : "these agents"} have woken each other too often in the last hour`,
    total: "agents have reached their hourly limit for waking each other",
  }[reason];
  return `I did not wake ${names.join(", ")}, because ${why}. Continue in a Paperclip task. A person can still mention them here.`;
}

export function createTalkBridge(ctx: PluginContext) {
  const handled = new Set<string>();
  /** Runs in progress, by the message and the account that should reply to it. */
  const answering = new Map<string, { secret: string; replied: boolean }>();
  const limits = createAgentLimits();
  const forPeople = createQueue();
  const forAgents = createQueue();

  /** Finds the company whose bot secret signed this message and whose settings let its sender wake agents. */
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
      const trusted = Array.isArray(config.trustedUsers) && config.trustedUsers.includes(message.senderId);
      const accountPrefix = String(config.accountPrefix ?? "");
      const agentWakesPerHour = Number(config.agentWakesPerHour ?? DEFAULT_WAKES_PER_HOUR);
      // Without a prefix, a person's account could pass for an agent's.
      const maybeAgent = accountPrefix !== "" && message.senderId.startsWith(accountPrefix)
        && agentWakesPerHour > 0 && message.mentions.length > 0;
      // Secret reads are rate limited, so look at the sender first.
      if (!config.botSecret || !config.nextcloudUrl || !(trusted || maybeAgent)) continue;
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
        trusted,
        accountPrefix,
        groups: (config.groups ?? {}) as Record<string, string[]>,
        maxParallel: Number(config.maxParallel ?? 4),
        agentWakesPerHour,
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
  async function wake(settings: Settings, message: TalkMessage, { agent, account }: Mentioned, talkRun: TalkRun): Promise<void> {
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
          prompt: prompt(message, talkRun.turn > 0),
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
      limits.end(talkRun);
      if (sessionId) await ctx.agents.sessions.close(sessionId, settings.companyId).catch(() => {});
    }
  }

  function start(queue: ReturnType<typeof createQueue>, limit: number, settings: Settings, message: TalkMessage, mentioned: Mentioned[], turn: number): void {
    if (!mentioned.length) return;
    queue.add(mentioned.map(each => {
      const talkRun = limits.begin(each.account, turn);
      return () => wake(settings, message, each, talkRun);
    }), limit);
    // Talk waits only a few seconds for this webhook, so do not hold it for the answer.
    void answer(settings, message, { reaction: "👀" });
  }

  /** An agent wakes only the colleagues that it names, and only within the limits. */
  function wakeForAgent(settings: Settings, message: TalkMessage, sender: Mentioned, mentioned: Mentioned[]): void {
    const turn = limits.turnOf(sender.account);
    const allowed: Mentioned[] = [];
    const refused = new Map<Refusal, string[]>();
    for (const each of mentioned) {
      if (each.agent.id === sender.agent.id) continue;
      const reason = limits.refuse(sender.account, each.account, turn, settings.agentWakesPerHour);
      if (!reason) allowed.push(each);
      else if (limits.shouldNotify(`${message.room}:${reason}:${reason === "total" ? "" : [sender.account, each.account].sort()}`)) {
        refused.set(reason, [...refused.get(reason) ?? [], each.agent.name]);
      }
    }
    start(forAgents, Math.min(MAX_PARALLEL_FOR_AGENTS, settings.maxParallel), settings, message, allowed, turn);
    for (const [reason, names] of refused) {
      void answer(settings, message, { reply: refusalNotice(reason, sender.agent.name, names) });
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

    const agents = await ctx.agents.list({ companyId: settings.companyId });
    const find = (accounts: string[]) =>
      [...new Set(accounts)].flatMap(account => findAgent(agents, settings.accountPrefix, account) ?? []);
    // The limits hold for every agent, also for one that is in the list of trusted people.
    const sender = settings.accountPrefix ? findAgent(agents, settings.accountPrefix, message.senderId) : null;
    if (sender) return wakeForAgent(settings, message, sender, find(message.mentions));
    if (!settings.trusted) return;

    const mentioned = find([...message.users, ...message.groups.flatMap(group => settings.groups[group] ?? [])]);
    const unknown = message.groups.some(group => !settings.groups[group]);
    start(forPeople, settings.maxParallel, settings, message, mentioned, 0);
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
