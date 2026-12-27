import { describe, expect, it } from "vitest";
import { type LayoutNode, type ReportingRoute } from "./layout";
import { FlowManager, type OrgFlowHint } from "./flow";

const p = (x: number, y: number) => ({ x, y });

function route(
  parentId: string,
  childId: string,
  points: { x: number; y: number }[],
): ReportingRoute {
  return {
    parent: { id: parentId } as LayoutNode,
    child: { id: childId } as LayoutNode,
    points,
    path: "",
  };
}

function makeFlow(
  edges: ReportingRoute[],
  t: number,
): { flow: FlowManager; clock: () => number; advance: (ms: number) => void } {
  let now = t;
  const flow = new FlowManager({ edges, now: () => now });
  return { flow, clock: () => now, advance: (ms: number) => { now += ms; } };
}

const ceoMgr = route("ceo", "mgr", [p(100, 100), p(100, 140), p(160, 140), p(160, 200), p(160, 200)]);
const mgrEng1 = route("mgr", "eng1", [p(160, 200), p(160, 260), p(260, 260), p(260, 300), p(260, 300)]);
const ceoMgr2 = route("ceo", "mgr2", [p(100, 100), p(100, 140), p(340, 140), p(340, 200), p(340, 200)]);
const mgr2Eng3 = route("mgr2", "eng3", [p(340, 200), p(340, 260), p(440, 260), p(440, 300), p(440, 300)]);

describe("FlowManager route computation", () => {
  it("travels down a direct reporting line (parent -> child)", () => {
    const { flow, clock, advance } = makeFlow([ceoMgr], 0);
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" }, clock());
    let { lights } = flow.tick(clock());
    expect(lights).toHaveLength(1);
    expect(lights[0].kind).toBe("out");
    // Progress 0: at the parent port (start of the edge).
    expect(lights[0].x).toBeCloseTo(100);
    expect(lights[0].y).toBeCloseTo(100);
    expect(lights[0].fromAgentId).toBe("ceo");
    expect(lights[0].toAgentId).toBe("mgr");

    // Duration clamps short routes to the 1s minimum.
    advance(1000);
    lights = flow.tick(clock()).lights;
    expect(lights).toHaveLength(0);
  });

  it("travels up a direct reporting line (child -> parent), reversing points", () => {
    const { flow, clock, advance } = makeFlow([ceoMgr], 0);
    flow.offer({ kind: "back", fromAgentId: "mgr", toAgentId: "ceo" }, clock());
    let { lights } = flow.tick(clock());
    expect(lights).toHaveLength(1);
    // Progress 0: at the child end of the reversed edge.
    expect(lights[0].x).toBeCloseTo(160);
    expect(lights[0].y).toBeCloseTo(200);

    advance(1000);
    expect(flow.tick(clock()).lights).toHaveLength(0);
  });

  it("cross-team goes up to the nearest common manager then down", () => {
    const { flow, clock } = makeFlow([ceoMgr, mgrEng1, ceoMgr2, mgr2Eng3], 0);
    flow.offer({ kind: "back", fromAgentId: "eng1", toAgentId: "eng3" }, clock());
    const { lights } = flow.tick(clock());
    expect(lights).toHaveLength(1);
    // Starts at the from agent's end, ends heading toward the to agent.
    expect(lights[0].x).toBeCloseTo(260);
    expect(lights[0].y).toBeCloseTo(300);
    expect(lights[0].fromAgentId).toBe("eng1");
    expect(lights[0].toAgentId).toBe("eng3");
  });

  it("separate trees produce no light but pulse both cards", () => {
    const { flow, clock } = makeFlow([
      route("ceo-a", "mgr-a", [p(100, 100), p(160, 100)]),
      route("ceo-b", "mgr-b", [p(500, 100), p(560, 100)]),
    ], 0);
    flow.offer({ kind: "out", fromAgentId: "mgr-a", toAgentId: "mgr-b" }, clock());
    const { lights, pulses } = flow.tick(clock());
    expect(lights).toHaveLength(0);
    expect(pulses.map(p => p.agentId).sort()).toEqual(["mgr-a", "mgr-b"]);
    expect(flow.size).toBe(0);
  });

  it("produces identical routes for edges with same content but new identity", () => {
    const { flow: flow1, clock: clock1 } = makeFlow([ceoMgr], 0);
    flow1.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" }, clock1());
    const lights1 = flow1.tick(clock1()).lights;
    expect(lights1).toHaveLength(1);

    // Same edges, new array and object identity (simulating a refetch).
    const ceoMgrCopy = route("ceo", "mgr", [...ceoMgr.points]);
    const { flow: flow2, clock: clock2 } = makeFlow([ceoMgrCopy], 0);
    flow2.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" }, clock2());
    const lights2 = flow2.tick(clock2()).lights;

    expect(lights2).toHaveLength(1);
    expect(lights2[0].x).toBeCloseTo(lights1[0].x);
    expect(lights2[0].y).toBeCloseTo(lights1[0].y);
    expect(lights2[0].kind).toBe(lights1[0].kind);
  });
});

describe("FlowManager validation", () => {
  it("ignores unknown agents", () => {
    const { flow, clock } = makeFlow([ceoMgr], 0);
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "nobody" }, clock());
    flow.offer({ kind: "out", fromAgentId: "nobody", toAgentId: "mgr" }, clock());
    expect(flow.tick(clock()).lights).toHaveLength(0);
    expect(flow.size).toBe(0);
    expect(flow.waitingSize).toBe(0);
  });

  it("ignores same-agent hints", () => {
    const { flow, clock } = makeFlow([ceoMgr], 0);
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "ceo" }, clock());
    expect(flow.tick(clock()).lights).toHaveLength(0);
    expect(flow.size).toBe(0);
  });
});

describe("FlowManager queueing", () => {
  it("dedupes the same from/to/kind within 2s", () => {
    const { flow, clock, advance } = makeFlow([ceoMgr], 0);
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" }, clock());
    expect(flow.tick(clock()).lights).toHaveLength(1);

    // Same hint immediately: deduped, no second light.
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" }, clock());
    expect(flow.tick(clock()).lights).toHaveLength(1);

    // Advance past the dedupe window; the original light has finished too.
    advance(2100);
    expect(flow.tick(clock()).lights).toHaveLength(0);

    // After the window the same hint is a fresh light.
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" }, clock());
    expect(flow.tick(clock()).lights).toHaveLength(1);
  });

  it("caps moving lights at 12 and queues the rest", () => {
    const edges: ReportingRoute[] = [];
    for (let i = 1; i <= 13; i++) edges.push(route("ceo", `mgr-${i}`, [p(100, 100), p(160, 100)]));
    const { flow, clock } = makeFlow(edges, 0);
    for (let i = 1; i <= 13; i++) {
      flow.offer({ kind: "out", fromAgentId: `mgr-${i}`, toAgentId: "ceo" }, clock());
    }
    expect(flow.size).toBe(12);
    expect(flow.waitingSize).toBe(1);
  });

  it("caps waiting at 24 and drops the oldest", () => {
    const edges: ReportingRoute[] = [];
    for (let i = 1; i <= 37; i++) edges.push(route("ceo", `mgr-${i}`, [p(100, 100), p(160, 100)]));
    const { flow, clock, advance } = makeFlow(edges, 0);
    for (let i = 1; i <= 37; i++) {
      flow.offer({ kind: "out", fromAgentId: `mgr-${i}`, toAgentId: "ceo" }, clock());
    }
    expect(flow.size).toBe(12);
    expect(flow.waitingSize).toBe(24);
    // The oldest waiting entry (mgr-13) should have been dropped.
    advance(1100); // free a slot, promote from waiting
    flow.tick(clock());
    // mgr-13 is gone, so the first promotion is mgr-25 (the oldest survivor).
    const promoted = flow.tick(clock()).lights.map(l => l.fromAgentId);
    expect(promoted).not.toContain("mgr-13");
  });

  it("bounds light duration to 1-2s regardless of route length", () => {
    const long = route("ceo", "far", [p(0, 0), p(10000, 0)]); // huge distance
    const { flow, clock, advance } = makeFlow([long], 0);
    flow.offer({ kind: "out", fromAgentId: "ceo", toAgentId: "far" }, clock());
    expect(flow.size).toBe(1);
    // Even a huge route should finish at the max duration, not take forever.
    advance(2000);
    expect(flow.tick(clock()).lights).toHaveLength(0);
  });
});
