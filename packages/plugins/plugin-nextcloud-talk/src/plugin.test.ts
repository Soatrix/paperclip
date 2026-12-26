import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InvocationScopeDeniedError, type AgentSessionEvent, type PluginContext } from "@paperclipai/plugin-sdk";
import { createAgentLimits, MAX_PAIR_WAKES, MAX_TURNS } from "./limits.js";
import { botRequest, parseTalkMessage } from "./talk.js";
import { createTalkBridge } from "./worker.js";

const SECRET = "s".repeat(64);
const user = (id: string) => ({ type: "user", id, name: id, "mention-id": id });

interface EventOptions {
  id?: string;
  sender?: string;
  text?: string;
  mentions?: Record<string, unknown>;
  replyTo?: string;
  replyToId?: string;
  secret?: string;
}

/** A webhook request as Talk 25 sends it. */
function delivery({ id = "7", sender = "dan", text = "{mention-user1}, are you here?", mentions = {}, replyTo, replyToId = "3", secret = SECRET }: EventOptions) {
  const rawBody = JSON.stringify({
    type: "Create",
    actor: { type: "Person", id: `users/${sender}`, name: "Dan" },
    object: {
      type: "Note",
      id,
      name: "message",
      content: JSON.stringify({ message: text, parameters: Object.keys(mentions).length ? mentions : [] }),
      ...(replyTo && { inReplyTo: { actor: { id: `users/${replyTo}` }, object: { id: replyToId } } }),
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
  const started: Array<{ agent: string; prompt: string; end: (event: Partial<AgentSessionEvent>) => void }> = [];
  const talk: Array<{ url: string; body: Record<string, unknown> }> = [];
  const open = new Set<string>();
  const state = { startError: null as Error | null, configError: null as Error | null, secretReads: 0 };
  const agents = [
    { id: "a1", name: "Kira (KM)", status: "idle" },
    { id: "a2", name: "Paige (PC)", status: "idle" },
    { id: "a3", name: "Alex (CEO)", status: "idle" },
    { id: "a4", name: "Old Kira", status: "terminated" },
  ];
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    companies: { list: async () => [{ id: "unconfigured" }, { id: "c1" }, { id: "unconfigured-too" }] },
    config: {
      get: async (id: string) => {
        if (state.configError) throw state.configError;
        // The host refuses companies without saved settings, because a webhook belongs to no company.
        if (id !== "c1" || !config) throw new InvocationScopeDeniedError("plugin", "config.get", "company context is required");
        return { nextcloudUrl: "https://cloud.example.com/", botSecret: { type: "secret_ref", secretId: "x" }, trustedUsers: ["dan"], accountPrefix: "agent-", ...config };
      },
    },
    secrets: { resolve: async () => { state.secretReads += 1; return SECRET; } },
    http: {
      fetch: async (url: string, init: RequestInit) => {
        talk.push({ url, body: JSON.parse(String(init.body)) });
        return new Response("{}", { status: 201 });
      },
    },
    agents: {
      list: async () => agents,
      sessions: {
        create: async (agentId: string) => {
          const sessionId = `${agentId}-${open.size}-${started.length}`;
          open.add(sessionId);
          return { sessionId };
        },
        sendMessage: async (sessionId: string, _company: string, opts: { prompt: string; onEvent: (event: AgentSessionEvent) => void }) => {
          if (state.startError) throw state.startError;
          started.push({ agent: sessionId.split("-")[0]!, prompt: opts.prompt, end: event => opts.onEvent(event as AgentSessionEvent) });
          return { runId: "run" };
        },
        close: async (sessionId: string) => { open.delete(sessionId); },
      },
    },
  };
  const onWebhook = createTalkBridge(ctx as unknown as PluginContext);
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return { started, talk, open, state, send: async (options: EventOptions) => { await onWebhook(delivery(options)); await settle(); }, settle };
}

const kira = { "mention-user1": user("agent-kira") };

const paige = { "mention-user1": user("agent-paige") };
const everyone = { "mention-call1": { type: "call", id: "room1", name: "Office" } };

describe("agents that mention each other", () => {
  it("wakes only the colleague that an agent mentions by name", async () => {
    const bridge = setup({ groups: { room1: ["agent-kira", "agent-alex"], Finance: ["agent-alex"] } });
    await bridge.send({ id: "1", sender: "agent-paige", mentions: everyone });
    await bridge.send({ id: "2", sender: "agent-paige", mentions: { "mention-user-group1": { type: "user-group", id: "Finance", name: "Finance" } } });
    await bridge.send({ id: "3", sender: "agent-paige", text: "Yes.", replyTo: "agent-alex" });
    expect(bridge.state.secretReads).toBe(0);
    await bridge.send({ id: "4", sender: "agent-paige", mentions: paige });
    await bridge.send({ id: "5", sender: "agent-nobody", mentions: kira });
    expect(bridge.started).toEqual([]);
    expect(bridge.talk).toEqual([]);
    await bridge.send({ id: "6", sender: "agent-paige", mentions: { ...everyone, ...kira }, replyTo: "agent-alex" });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1"]);
    expect(bridge.started[0]!.prompt).toContain("--to agent-paige");
    expect(bridge.talk.map(call => call.body)).toEqual([{ reaction: "👀" }]);
  });

  it("refuses an agent's message that Talk did not sign", async () => {
    const bridge = setup();
    await expect(bridge.send({ sender: "agent-paige", mentions: kira, secret: "wrong" })).rejects.toThrow(/signature/);
    expect(bridge.started).toEqual([]);
  });

  it("does nothing when it is turned off or there is no account prefix", async () => {
    const off = setup({ agentWakesPerHour: 0 });
    await off.send({ sender: "agent-paige", mentions: kira });
    const noPrefix = setup({ accountPrefix: "" });
    await noPrefix.send({ sender: "paige", mentions: { "mention-user1": user("kira") } });
    expect([...off.started, ...noPrefix.started]).toEqual([]);
  });

  /** Two agents that always mention each other again, until nothing starts any more. */
  async function pingPong(bridge: ReturnType<typeof setup>, options: (step: number) => EventOptions = () => ({})) {
    const before = bridge.started.length;
    let step = 0;
    let sender = "agent-paige";
    for (; step < 50; step += 1) {
      const count = bridge.started.length;
      await bridge.send({ id: String(1000 + before * 100 + step), sender, mentions: sender === "agent-paige" ? kira : paige, ...options(step) });
      if (bridge.started.length === count) break;
      sender = sender === "agent-paige" ? "agent-kira" : "agent-paige";
      bridge.started.at(-1)!.end({ eventType: "done" });
      await bridge.settle();
    }
    return bridge.started.length - before;
  }

  it("stops two agents that keep mentioning each other, and says so once", async () => {
    const bridge = setup();
    expect(await pingPong(bridge)).toBe(MAX_TURNS);
    const notices = () => bridge.talk.filter(call => /did not wake/.test(String(call.body.message)));
    expect(notices()).toHaveLength(1);
    expect(await pingPong(bridge)).toBe(0);
    expect(notices()).toHaveLength(1);
  });

  it("holds the limits for an agent that is in the list of trusted people", async () => {
    expect(await pingPong(setup({ trustedUsers: ["dan", "agent-paige", "agent-kira"] }))).toBe(MAX_TURNS);
  });

  it("stops a circle of three agents", async () => {
    const bridge = setup();
    const circle = ["agent-kira", "agent-paige", "agent-alex"];
    for (let step = 0; step < 30; step += 1) {
      await bridge.send({ id: String(step + 1), sender: circle[step % 3], mentions: { "mention-user1": user(circle[(step + 1) % 3]!) } });
      // An agent that was not woken sends nothing, so the circle ends here.
      if (bridge.started.length === step) break;
      bridge.started.at(-1)!.end({ eventType: "done" });
      await bridge.settle();
    }
    expect(bridge.started).toHaveLength(MAX_TURNS);
  });

  it("lets a person start a stopped conversation again, up to the limit for the pair", async () => {
    const bridge = setup();
    await pingPong(bridge);
    await bridge.send({ id: "1", mentions: paige });
    expect(bridge.started).toHaveLength(MAX_TURNS + 1);
    expect(bridge.started.at(-1)!.prompt).not.toContain("another agent");
    bridge.started.at(-1)!.end({ eventType: "done" });
    await bridge.settle();
    // The first refusal counted as well, so one more fits in this hour.
    expect(await pingPong(bridge)).toBe(MAX_PAIR_WAKES - MAX_TURNS - 1);
  });

  it("holds the hourly limit for all agents, but not for a person", async () => {
    const bridge = setup({ agentWakesPerHour: 1 });
    await bridge.send({ id: "1", sender: "agent-paige", mentions: kira });
    await bridge.send({ id: "2", sender: "agent-alex", mentions: paige });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1"]);
    expect(bridge.talk.at(-1)!.body.message).toMatch(/hourly limit/);
    await bridge.send({ id: "3", mentions: paige });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1", "a2"]);
  });

  it("does not let agents' runs keep a person waiting", async () => {
    const bridge = setup({ maxParallel: 1 });
    await bridge.send({ id: "1", sender: "agent-paige", mentions: kira });
    await bridge.send({ id: "2", sender: "agent-alex", mentions: kira });
    expect(bridge.started).toHaveLength(1);
    await bridge.send({ id: "3", mentions: paige });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1", "a2"]);
  });

  it("forgets old wakes after an hour, but keeps a pair stopped while it keeps trying", () => {
    let minutes = 0;
    const limits = createAgentLimits(() => minutes * 60_000);
    const tries = (count: number, every: number) => Array.from({ length: count }, () => {
      minutes += every;
      return limits.refuse("a", "b", 1, 100);
    });
    expect(tries(MAX_PAIR_WAKES, 1).every(result => result === null)).toBe(true);
    expect(new Set(tries(60, 5))).toEqual(new Set(["pair"]));
    minutes += 60;
    expect(limits.refuse("b", "a", 1, 100)).toBeNull();
    expect(limits.refuse("a", "c", 1, 100)).toBeNull();

    const run = limits.begin("d", 3);
    minutes += 600;
    expect(limits.turnOf("d")).toBe(4);
    limits.end(run);
    minutes += 9;
    expect(limits.turnOf("d")).toBe(4);
    minutes += 1;
    expect(limits.turnOf("d")).toBe(1);
  });
});

describe("Nextcloud Talk mentions", () => {
  it("wakes the mentioned agent, marks the message and closes the session at the end", async () => {
    const bridge = setup();
    await bridge.send({ mentions: { ...kira, file: { type: "user", id: "agent-paige", name: "a file" } } });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1"]);
    expect(bridge.started[0]!.prompt).toContain("> @agent-kira, are you here?");
    expect(bridge.started[0]!.prompt).toContain("talk send room1 --reply-to 7");
    expect(bridge.talk).toEqual([{ url: "https://cloud.example.com/ocs/v2.php/apps/spreed/api/v1/bot/room1/reaction/7", body: { reaction: "👀" } }]);
    bridge.started[0]!.end({ eventType: "done" });
    await bridge.settle();
    expect(bridge.open.size).toBe(0);
    expect(bridge.talk).toHaveLength(1);
  });

  it("wakes the author of the message that a trusted person replies to", async () => {
    const bridge = setup();
    await bridge.send({ text: "and then?", replyTo: "agent-paige" });
    expect(bridge.started.map(run => run.agent)).toEqual(["a2"]);
  });

  it("ignores other senders, plain messages, people and unknown accounts", async () => {
    const bridge = setup();
    await bridge.send({ id: "1", sender: "guest", mentions: kira });
    await bridge.send({ id: "2", text: "hello" });
    expect(bridge.state.secretReads).toBe(0);
    await bridge.send({ id: "3", mentions: { "mention-user1": user("kira") } });
    await bridge.send({ id: "4", mentions: { "mention-user1": user("agent-nobody") } });
    expect(bridge.started).toEqual([]);
    expect(bridge.talk).toEqual([]);
  });

  it("refuses a message that Talk did not sign", async () => {
    const bridge = setup();
    await expect(bridge.send({ mentions: kira, secret: "wrong" })).rejects.toThrow(/signature/);
    expect(bridge.started).toEqual([]);
  });

  it("reports a failed delivery when it cannot read any settings", async () => {
    await expect(setup(null).send({ mentions: kira })).rejects.toThrow(/company context/);
    const bridge = setup();
    bridge.state.configError = new Error("timed out");
    await expect(bridge.send({ mentions: kira })).rejects.toThrow("timed out");
  });

  it("wakes an agent once for a repeated delivery, and again for a new message", async () => {
    const bridge = setup();
    await bridge.send({ mentions: kira });
    await bridge.send({ mentions: kira });
    await bridge.send({ id: "8", mentions: kira });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1", "a1"]);
    expect(bridge.open.size).toBe(2);
  });

  it("wakes everyone in the room a few at a time", async () => {
    const bridge = setup({ groups: { room1: ["dan", "agent-kira", "agent-paige", "agent-alex"] }, maxParallel: 2 });
    await bridge.send({ mentions: { "mention-call1": { type: "call", id: "room1", name: "Office" }, ...kira } });
    expect(bridge.started.map(run => run.agent)).toEqual(["a1", "a2"]);
    bridge.started[0]!.end({ eventType: "done" });
    await bridge.settle();
    expect(bridge.started.map(run => run.agent)).toEqual(["a1", "a2", "a3"]);
  });

  it("says so in the room when it cannot tell who to wake, or a run does not work", async () => {
    const bridge = setup({ groups: { Finance: ["agent-alex"] } });
    await bridge.send({ id: "1", mentions: { "mention-call1": { type: "call", id: "room1", name: "Office" } } });
    expect(bridge.talk.at(-1)!.body).toMatchObject({ replyTo: 1, message: expect.stringContaining("nobody was woken") });
    await bridge.send({ id: "2", mentions: { "mention-user-group1": { type: "user-group", id: "Finance", name: "Finance" } } });
    expect(bridge.started.map(run => run.agent)).toEqual(["a3"]);
    bridge.started[0]!.end({ eventType: "error", payload: null });
    await bridge.settle();
    expect(bridge.talk.at(-1)!.body.message).toMatch(/^Alex \(CEO\) started but did not finish/);
    bridge.state.startError = new Error("Agent is paused");
    await bridge.send({ id: "3", mentions: kira });
    expect(bridge.talk.at(-1)!.body.message).toBe("Kira (KM) could not start: Agent is paused");
    expect(bridge.open.size).toBe(0);
  });

  it("stays quiet about a run that is cut off after the agent has replied", async () => {
    const endsWithNotice = async (reply: EventOptions) => {
      const bridge = setup();
      await bridge.send({ id: "7", mentions: kira });
      await bridge.send({ id: "8", sender: "agent-kira", text: "Yes.", replyTo: "dan", replyToId: "7", ...reply }).catch(() => {});
      bridge.started[0]!.end({ eventType: "error", payload: null });
      await bridge.settle();
      return bridge.talk.some(call => /did not finish/.test(String(call.body.message)));
    };
    expect(await endsWithNotice({})).toBe(false);
    expect(await endsWithNotice({ replyToId: "6" })).toBe(true);
    expect(await endsWithNotice({ sender: "agent-paige" })).toBe(true);
    expect(await endsWithNotice({ secret: "wrong" })).toBe(true);
  });

  it("skips edits, reactions, guests and damaged events", () => {
    const event = JSON.parse(delivery({ mentions: kira }).rawBody);
    expect(parseTalkMessage(event)).toMatchObject({ users: ["agent-kira"], groups: [] });
    expect(parseTalkMessage({ ...event, type: "Like" })).toBeNull();
    expect(parseTalkMessage({ ...event, actor: { id: "guests/abc" } })).toBeNull();
    expect(parseTalkMessage({ ...event, target: { id: "../admin" } })).toBeNull();
    expect(parseTalkMessage({ ...event, object: { ...event.object, content: "{" } })).toBeNull();
    expect(parseTalkMessage(null)).toBeNull();
  });

  it("signs bot requests over the text that Talk checks", () => {
    const message = parseTalkMessage(JSON.parse(delivery({ mentions: kira }).rawBody))!;
    const { init } = botRequest("https://cloud.example.com", SECRET, message, { reply: "Hello" });
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Nextcloud-Talk-Bot-Signature"]).toBe(
      createHmac("sha256", SECRET).update(`${headers["X-Nextcloud-Talk-Bot-Random"]}Hello`).digest("hex"));
    expect(JSON.parse(String(init.body))).toEqual({ message: "Hello", replyTo: 7 });
  });
});
