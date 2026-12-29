import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InvocationScopeDeniedError, type AgentSessionEvent, type PluginContext } from "@paperclipai/plugin-sdk";
import { followUpId } from "./followup.js";
import { createTalkBridge } from "./worker.js";

/** Offline regression checks for Nextcloud Talk mention/reply routing.
 *
 * All actors and payloads are synthetic. No live Talk messages are used, and the
 * actual message 1355 content is never replayed. The plugin SDK is exercised
 * through a mocked PluginContext, so no network or Nextcloud call is made.
 */

const SECRET = "s".repeat(64);
const user = (id: string) => ({ type: "user", id, name: id, "mention-id": id });

interface EventOptions {
  id?: string;
  sender?: string;
  text?: string;
  mentions?: Record<string, unknown>;
  replyTo?: string;
  replyToId?: string;
  toBot?: string;
  secret?: string;
}

/** A webhook request as Talk sends it. */
function delivery({
  id = "7",
  sender = "dan",
  text = "{mention-user1}, are you here?",
  mentions = {},
  replyTo,
  replyToId = "3",
  toBot,
  secret = SECRET,
}: EventOptions) {
  const rawBody = JSON.stringify({
    type: "Create",
    actor: { type: "Person", id: `users/${sender}`, name: "Dan" },
    object: {
      type: "Note",
      id,
      name: "message",
      content: JSON.stringify({ message: text, parameters: Object.keys(mentions).length ? mentions : [] }),
      ...(replyTo && { inReplyTo: { actor: { id: `users/${replyTo}` }, object: { id: replyToId } } }),
      ...(toBot && { inReplyTo: { actor: { id: "bots/bot-abc" }, object: { id: replyToId, content: JSON.stringify({ message: toBot, parameters: [] }) } } }),
    },
    target: { type: "Collection", id: "room1", name: "Office" },
  });
  const random = "r".repeat(64);
  return {
    endpointKey: "talk",
    requestId: id,
    rawBody,
    headers: {
      "x-nextcloud-talk-random": random,
      "x-nextcloud-talk-signature": createHmac("sha256", secret).update(random + rawBody).digest("hex"),
    },
  };
}

function setup(config: Record<string, unknown> | null = {}) {
  const started: Array<{ agent: string; prompt: string; end: (event: Partial<import("@paperclipai/plugin-sdk").AgentSessionEvent>) => void }> = [];
  const talk: Array<{ url: string; body: Record<string, unknown> }> = [];
  const tasks: Array<Record<string, any>> = [];
  const wakeups: string[] = [];
  const state = {
    members: [{ principalType: "user", principalId: "u1", status: "active", membershipRole: "owner" }],
    refusedRooms: [] as string[],
    taskError: null as Error | null,
    configError: null as Error | null,
    taskErrorSet: false as boolean,
    comments: [] as unknown[],
    otherTasks: [] as Array<Record<string, any>>,
    secretReads: 0,
  };
  const agents = [
    { id: "a1", name: "Kira (KM)", status: "idle" },
    { id: "a2", name: "Paige (PC)", status: "idle" },
    { id: "a3", name: "Alex (CEO)", status: "idle" },
  ];
  const ctx = {
    manifest: { id: "paperclip.nextcloud-talk" },
    issues: {
      create: async (input: Record<string, unknown>) => {
        if (state.taskError) throw state.taskError;
        const task = { ...input, id: `t${tasks.length + 1}`, identifier: `ABC-${tasks.length + 1}`, originKind: "plugin:paperclip.nextcloud-talk" };
        tasks.push(task);
        return task;
      },
      list: async (input: Record<string, unknown>) =>
        tasks.filter(task => task.originKind === input.originKind && task.originId === input.originId),
      get: async (id: string) => [...tasks, ...state.otherTasks].find(task => task.id === id || task.identifier === id) ?? null,
      requestWakeup: async (id: string) => { wakeups.push(id); return { queued: true, runId: null }; },
      listComments: async () => state.comments,
      listInteractions: async (id: string) => [],
      respondInteraction: async () => ({ interaction: null, applied: false }),
      createComment: async () => {},
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    companies: { list: async () => [{ id: "unconfigured" }, { id: "c1" }, { id: "unconfigured-too" }] },
    config: {
      get: async (id: string) => {
        if (state.configError) throw state.configError;
        if (id !== "c1" || !config) throw new InvocationScopeDeniedError("plugin", "config.get", "company context is required");
        return { nextcloudUrl: "https://cloud.example.com/", botSecret: { type: "secret_ref", secretId: "x" }, trustedUsers: ["dan"], accountPrefix: "agent-", ...config };
      },
    },
    access: { members: { list: async () => state.members } },
    secrets: { resolve: async () => { state.secretReads += 1; return SECRET; } },
    http: {
      fetch: async (_url: string, init: RequestInit) => {
        talk.push({ url: String(_url), body: JSON.parse(String(init.body)) });
        return new Response("{}", { status: 201 });
      },
    },
    agents: {
      list: async () => agents,
      get: async (id: string) => agents.find(agent => agent.id === id) ?? null,
      sessions: {
        create: async (agentId: string) => ({ sessionId: `${agentId}-${started.length}` }),
        sendMessage: async (sessionId: string, _company: string, opts: { prompt: string; onEvent: (event: { eventType: string; message?: string | null; payload?: unknown }) => void }) => {
          if (state.taskError) throw state.taskError;
          started.push({ agent: sessionId.split("-")[0]!, prompt: opts.prompt, end: event => opts.onEvent(event as never) });
          return { runId: "run" };
        },
        close: async () => {},
      },
    },
  };
  const makeBridge = () => createTalkBridge(ctx as unknown as PluginContext);
  let { onWebhook } = makeBridge();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const restart = () => { onWebhook = makeBridge().onWebhook; };
  return { tasks, wakeups, restart, started, talk, state, send: async (options: EventOptions) => { await onWebhook(delivery(options)); await settle(); }, settle };
}

const kira = { "mention-user1": user("agent-kira") };
const paige = { "mention-user2": user("agent-paige") };
const alex = { "mention-user3": user("agent-alex") };
const everyone = { "mention-call1": { type: "call", id: "room1", name: "Office" }};

/** Ends every in-progress run with the given result, in started order. */
type RunEnd = { eventType: string; message?: string | null; payload?: unknown };
async function endAll(bridge: ReturnType<typeof setup>, result: RunEnd) {
  for (const run of bridge.started.slice()) run.end(result as Partial<AgentSessionEvent>);
  await bridge.settle();
}

describe("Talk multi-recipient routing regression (offline)", () => {
  describe("(a) room mention and direct mentions", () => {
    it("wakes every room agent for a room mention alone", async () => {
      const bridge = setup({ groups: { room1: ["dan", "agent-kira", "agent-paige", "agent-alex"] } });
      await bridge.send({ mentions: everyone });
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      expect(bridge.started.map(run => run.agent).sort()).toEqual(["a1", "a2", "a3"]);
      expect(bridge.tasks).toHaveLength(3);
    });

    it("wakes both agents for two direct mentions alone", async () => {
      const bridge = setup();
      await bridge.send({ id: "1", mentions: { ...kira, ...paige } });
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      expect(bridge.started.map(run => run.agent).sort()).toEqual(["a1", "a2"]);
      expect(bridge.tasks).toHaveLength(2);
    });

    it("wakes the union for a room mention plus direct mentions together", async () => {
      const bridge = setup({ groups: { room1: ["dan", "agent-kira", "agent-paige", "agent-alex"] } });
      await bridge.send({ id: "1", mentions: { ...everyone, ...alex } });
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      // alex is named directly and also in the room group, deduplicated to a single wake.
      expect(bridge.started.map(run => run.agent).sort()).toEqual(["a1", "a2", "a3"]);
      expect(bridge.tasks).toHaveLength(3);
    });

    it("keeps a distinct obligation for each directly named recipient when a room member answers first", async () => {
      const bridge = setup({ groups: { room1: ["dan", "agent-kira", "agent-paige", "agent-alex"] } });
      // Room mention plus two direct mentions: kira and paige are named directly, alex is reached
      // through the room group. Every named recipient must keep a distinct obligation even though
      // kira answers first.
      await bridge.send({ id: "1", mentions: { ...everyone, ...kira, ...paige } });
      const kiraRun = bridge.started.find(run => run.agent === "a1")!;
      kiraRun.end({ eventType: "done", message: "TALK-RESULT: OPEN" });
      const paigeRun = bridge.started.find(run => run.agent === "a2")!;
      paigeRun.end({ eventType: "done", message: "TALK-RESULT: OPEN" });
      const alexRun = bridge.started.find(run => run.agent === "a3")!;
      alexRun.end({ eventType: "done", message: "TALK-RESULT: OPEN" });
      await bridge.settle();
      expect(bridge.started.map(run => run.agent).sort()).toEqual(["a1", "a2", "a3"]);
      expect(bridge.tasks).toHaveLength(3);
      const owners = new Set(bridge.tasks.map(task => task.assigneeAgentId));
      expect(owners).toEqual(new Set(["a1", "a2", "a3"]));
      expect(bridge.tasks.filter(task => task.assigneeAgentId === "a1")).toHaveLength(1);
      expect(bridge.tasks.filter(task => task.assigneeAgentId === "a2")).toHaveLength(1);
    });
  });

  describe("(b) a third party answering first must not suppress another recipient", () => {
    it("still creates a distinct obligation for each named recipient", async () => {
      const bridge = setup();
      await bridge.send({ id: "1", mentions: { ...kira, ...paige } });
      // Kira's run answers first with an open obligation.
      const kiraRun = bridge.started.find(run => run.agent === "a1")!;
      kiraRun.end({ eventType: "done", message: "TALK-RESULT: OPEN" });
      // Paige's run answers afterwards, also open.
      const paigeRun = bridge.started.find(run => run.agent === "a2")!;
      paigeRun.end({ eventType: "done", message: "TALK-RESULT: OPEN" });
      await bridge.settle();
      expect(bridge.tasks).toHaveLength(2);
      const owners = new Set(bridge.tasks.map(task => task.assigneeAgentId));
      expect(owners).toEqual(new Set(["a1", "a2"]));
    });
  });

  describe("(c) repeated delivery and restart", () => {
    it("creates no duplicate task on repeated delivery of the same message", async () => {
      const bridge = setup();
      await bridge.send({ mentions: kira });
      await bridge.send({ mentions: kira }); // same id "7", repeated delivery
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      expect(bridge.tasks).toHaveLength(1);
    });

    it("re-establishes each recipient's wake after a restart, creating no duplicate tasks", async () => {
      const bridge = setup();
      await bridge.send({ id: "1", mentions: { ...kira, ...paige } });
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      expect(bridge.tasks).toHaveLength(2);
      const firstWakeups = bridge.wakeups.length;
      bridge.restart(); // in-memory handled/follow-up state is cleared, tasks persist
      await bridge.send({ id: "1", mentions: { ...kira, ...paige } }); // same message reprocessed after restart
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      // No duplicate task is created for either recipient...
      expect(bridge.tasks).toHaveLength(2);
      // ...but each existing open task's wake is re-established, so neither is orphaned.
      expect(bridge.wakeups.length).toBeGreaterThan(firstWakeups);
    });
  });

  describe("(d) per named request resolution", () => {
    it("records the action owner and reply target on each linked task", async () => {
      const bridge = setup();
      await bridge.send({ id: "1", mentions: { ...kira, ...paige } });
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      expect(bridge.tasks).toHaveLength(2);
      for (const task of bridge.tasks) {
        expect(task.assigneeAgentId).toBeTruthy(); // action owner recorded
        expect(task.originId).toMatch(/^room1:1:agent-/); // linked to the message and recipient
        expect(task.originKind).toBe("plugin:paperclip.nextcloud-talk");
      }
    });
  });

  describe("(e) unauthorised and stale recipients", () => {
    it("wakes nobody for an unknown, unauthorised recipient", async () => {
      const bridge = setup();
      await bridge.send({ id: "1", mentions: { "mention-user1": user("agent-nobody") } });
      expect(bridge.started).toEqual([]);
      expect(bridge.tasks).toEqual([]);
      expect(bridge.wakeups).toEqual([]);
    });
  });

  describe("(f) retries neither duplicate work nor suppress a second obligation", () => {
    it("retries a repeated message without duplicating, then honors a second distinct message", async () => {
      const bridge = setup();
      await bridge.send({ mentions: kira });      // message 7
      await bridge.send({ mentions: kira });      // repeat of 7 -> no duplicate
      await bridge.send({ id: "8", mentions: paige }); // distinct message -> second obligation
      await endAll(bridge, { eventType: "done", message: "TALK-RESULT: OPEN" });
      expect(bridge.tasks).toHaveLength(2);
      const owners = new Set(bridge.tasks.map(task => task.assigneeAgentId));
      expect(owners).toEqual(new Set(["a1", "a2"]));
    });
  });
});
