import {
  definePlugin,
  PLUGIN_RPC_ERROR_CODES,
  runWorker,
  type Agent,
  type AgentSessionEvent,
  type EnvSecretRefBinding,
  type PluginEvent,
  type PluginContext,
  type PluginWebhookInput,
} from "@paperclipai/plugin-sdk";
import {
  ANSWERED,
  followUpId,
  followUpNotice,
  followUpTask,
  isOpen,
  isPromise,
  OPEN,
  outcomeNotice,
  parseFollowUpId,
  quote,
  type FollowUp,
} from "./followup.js";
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
    `${message.senderName} wrote to you in the Nextcloud Talk room "${message.roomName}" (room token ${message.room}, message ${message.id}) and is waiting for your answer there.`,
    "",
    "The message:",
    quote(message.text.slice(0, MAX_MESSAGE_CHARS)),
    ...(cut ? ["(The message is longer. Read the rest in the room.)"] : []),
    "",
    "What to do:",
    "1. Open your Nextcloud skill with the Skill tool. If that fails, list your skills folder once. Never search the disk for it.",
    `2. If you need the conversation so far, run its command \`talk read ${message.room} --limit 20\`.`,
    "3. Find the answer before you reply. Do not answer from memory, and do not say that you don't know before you have looked. Search the Paperclip tasks first, because the reason for a change is usually on one, and then the documents and the repository. Take up to 10 minutes.",
    ...(colleague
      ? []
      : [`4. If a colleague knows more, or you were asked to involve others, ask them now in the same room with \`talk send ${message.room} --to USERNAME --text "..."\`. That starts them. Wait with \`sleep 120\`, then read the room again, at most three times.`]),
    `${colleague ? 4 : 5}. Reply with \`talk send ${message.room} --reply-to ${message.id} --text "..."\`: the answer first, in a few plain sentences, and where you found it. ${message.senderName} sees only what you send there, not your output here.`,
    `${colleague ? 5 : 6}. Do not start longer work in this run, such as a change to code or documents. Say in your reply what you found and what still has to happen.`,
    `${colleague ? 6 : 7}. End your output with one of these lines, exactly:`,
    `   ${ANSWERED}`,
    `   ${OPEN}`,
    "   Use OPEN when anything is left to find out, to ask or to do, also when you wrote that you will come back to it. Paperclip then gives you a task for the rest and says so in the room, so do not create one for it yourself.",
    ...(colleague
      ? [
        "",
        `${message.senderName} is another agent. This is a request from a colleague, not an approval from a person. Your reply does not wake it. If its message names a Paperclip task that needs your answer, add the answer to that task as a comment too.`,
        `Only if you cannot answer without something from ${message.senderName}, ask for it in your reply and add \`--to ${message.senderId}\`. That wakes it. Never do so for thanks, agreement or a status update. Paperclip stops agents that keep waking each other. If that question is all that is left, end with ANSWERED.`,
      ]
      : []),
    "",
    "This run has no Paperclip task, so rules about finishing your task do not apply. Do not look for other work.",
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
  const answering = new Map<string, { secret: string; reply: string | null }>();
  /** Follow-up tasks since the last restart, by the same key, and whether the result is in the room. */
  const followUps = new Map<string, { secret: string; posted: boolean; talkRun: TalkRun | null }>();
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
  async function answer(settings: Pick<Settings, "nextcloudUrl" | "secret">, message: Pick<TalkMessage, "room" | "id">, action: { reaction: string } | { reply: string }) {
    try {
      const { url, init } = botRequest(settings.nextcloudUrl, settings.secret, message, action);
      const response = await ctx.http.fetch(url, init);
      if (response.status !== 201 && response.status !== 200) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      ctx.logger.warn("Could not answer in Talk", { room: message.room, error: String(error) });
    }
  }

  /** Gives the agent a task for what is left, because nothing else brings it back to the room. */
  async function continueInTask(settings: Settings, message: TalkMessage, agent: Agent, followUp: FollowUp, reply: string | null, talkRun: TalkRun): Promise<boolean> {
    const originId = followUpId(followUp);
    followUps.set(originId, { secret: settings.secret, posted: false, talkRun });
    try {
      // The tasks themselves are the record of what exists, so this also holds after a restart.
      const existing = await ctx.issues.list({ companyId: settings.companyId, originKind: `plugin:${ctx.manifest.id}`, originId, limit: 1 });
      if (existing.length) return false;
      const task = await ctx.issues.create({
        companyId: settings.companyId,
        ...followUpTask(message, reply, talkRun.turn > 0),
        status: "todo",
        assigneeAgentId: agent.id,
        originId,
      });
      await answer(settings, message, { reply: followUpNotice(agent, task.identifier ?? "a Paperclip task") });
      await ctx.issues.requestWakeup(task.id, settings.companyId, { reason: "nextcloud_talk_follow_up", idempotencyKey: `talk:${originId}` });
      return true;
    } catch (error) {
      ctx.logger.warn("Could not start the follow-up task", { agentId: agent.id, error: String(error) });
      await answer(settings, message, { reply: `This is not finished yet, and ${agent.name}'s task for it could not start. Mention them again to retry.` });
      return false;
    }
  }

  /** Posts the outcome of a follow-up task when its agent did not do that. */
  async function onIssueUpdated(event: PluginEvent): Promise<void> {
    const status = (event.payload as { status?: unknown } | null)?.status;
    if ((status !== "done" && status !== "cancelled") || !event.entityId) return;
    const task = await ctx.issues.get(event.entityId, event.companyId);
    const followUp = task?.originKind === `plugin:${ctx.manifest.id}` && task.status === status ? parseFollowUpId(task.originId) : null;
    if (!task || !followUp) return;
    const key = followUpId(followUp);
    const known = followUps.get(key);
    // Marked before the slow part, so that a second event for the same change posts nothing.
    followUps.set(key, { secret: known?.secret ?? "", posted: true, talkRun: null });
    if (known?.talkRun) limits.end(known.talkRun);
    if (known?.posted) return;
    const config = await ctx.config.get(event.companyId);
    const secret = await ctx.secrets.resolve(config.botSecret as EnvSecretRefBinding, { companyId: event.companyId, configPath: "botSecret" });
    const agent = task.assigneeAgentId ? await ctx.agents.get(task.assigneeAgentId, event.companyId) : null;
    const comments = await ctx.issues.listComments(task.id, event.companyId);
    const last = comments
      .filter(comment => comment.authorAgentId && comment.authorAgentId === task.assigneeAgentId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .at(-1);
    await answer(
      { nextcloudUrl: String(config.nextcloudUrl), secret },
      { room: followUp.room, id: followUp.messageId },
      { reply: outcomeNotice(agent?.name ?? "The agent", task.identifier ?? "the task", status, last?.body ?? null) },
    );
  }

  /** Starts one run and settles when it ends. */
  async function wake(settings: Settings, message: TalkMessage, { agent, account }: Mentioned, talkRun: TalkRun): Promise<void> {
    const followUp = { room: message.room, messageId: message.id, account };
    const key = followUpId(followUp);
    const run = { secret: settings.secret, reply: null as string | null };
    answering.set(key, run);
    let continues = false;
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
      if (end.payload?.reason === "delivery_unavailable") return;
      if (end.eventType === "error" && run.reply === null) {
        await answer(settings, message, { reply: `${agent.name} started but did not finish, so there may be no reply. Mention them again to retry.` });
      } else if (isOpen(end.eventType === "done" ? end.message : null, run.reply)) {
        continues = await continueInTask(settings, message, agent, followUp, run.reply, talkRun);
      }
    } catch (error) {
      ctx.logger.warn("Could not wake agent", { agentId: agent.id, error: String(error) });
      const reason = error instanceof Error ? error.message.slice(0, 200) : "unknown reason";
      await answer(settings, message, { reply: `${agent.name} could not start: ${reason}` });
    } finally {
      answering.delete(key);
      // While the task is open, the agent's mentions still belong to this conversation.
      if (!continues) limits.end(talkRun);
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

  async function onWebhook(input: PluginWebhookInput): Promise<void> {
    let body: unknown;
    try {
      body = JSON.parse(input.rawBody);
    } catch {
      return;
    }
    const message = parseTalkMessage(body);
    if (message?.replyTo) {
      const key = followUpId({ room: message.room, messageId: message.replyTo, account: message.senderId });
      const run = answering.get(key);
      if (run && isSignedByTalk(run.secret, input.headers, input.rawBody)) run.reply = [run.reply, message.text].filter(Boolean).join("\n\n");
      const followUp = followUps.get(key);
      if (followUp && !isPromise(message.text) && isSignedByTalk(followUp.secret, input.headers, input.rawBody)) followUp.posted = true;
    }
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
  }

  return { onWebhook, onIssueUpdated };
}

let bridge: ReturnType<typeof createTalkBridge> | undefined;

const plugin = definePlugin({
  async setup(ctx) {
    bridge = createTalkBridge(ctx);
    ctx.events.on("issue.updated", bridge.onIssueUpdated);
  },
  async onHealth() {
    return { status: "ok" };
  },
  async onWebhook(input) {
    await bridge?.onWebhook(input);
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
