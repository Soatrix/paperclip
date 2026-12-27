import type { ReportingRoute } from "./layout";

/** A hint that work crossed a reporting line, produced server-side by the org flow hint. */
export interface OrgFlowHint {
  kind: "out" | "back";
  fromAgentId: string;
  toAgentId: string;
}

/** A light currently travelling along a route, ready to render. */
export interface FlowLight {
  id: string;
  kind: "out" | "back";
  x: number;
  y: number;
  progress: number; // 0..1 along the route
  fromAgentId: string;
  toAgentId: string;
}

/** A card border pulse for agents whose trees have no common manager. */
export interface FlowPulse {
  agentId: string;
  kind: "out" | "back";
}

interface Point { x: number; y: number; }

interface ActiveLight {
  id: string;
  kind: "out" | "back";
  points: Point[];
  cumulative: number[]; // cumulative distance from points[0] to points[i]
  totalLength: number;
  startTime: number;
  duration: number;
  fromAgentId: string;
  toAgentId: string;
}

interface QueuedLight {
  id: string;
  kind: "out" | "back";
  points: Point[];
  cumulative: number[];
  totalLength: number;
  duration: number;
  fromAgentId: string;
  toAgentId: string;
  startTime: number; // set when promoted to active
}

export interface FlowOptions {
  edges: ReportingRoute[];
  now: () => number;
  /** Defaults mirror the --org-flow-* CSS tokens; kept overridable for tests. */
  dedupeMs?: number;
  maxMoving?: number;
  maxWaiting?: number;
  durationMinMs?: number;
  durationMaxMs?: number;
  travelSpeedPxPerMs?: number;
  pulseDurationMs?: number;
}

const DEFAULTS: Required<Pick<FlowOptions, "dedupeMs" | "maxMoving" | "maxWaiting" | "durationMinMs" | "durationMaxMs" | "travelSpeedPxPerMs" | "pulseDurationMs">> = {
  dedupeMs: 2000,              // same from/to/kind within 2s => one light
  maxMoving: 12,               // lights animating at once
  maxWaiting: 24,              // queued lights, drop oldest when full
  durationMinMs: 1000,         // light always completes within this window
  durationMaxMs: 2000,         // no matter how long the route
  travelSpeedPxPerMs: 0.4,     // px per ms; duration clamped to the token window
  pulseDurationMs: 1400,       // separate-tree card border pulse
};

/** Build parent->child and child->parent indexes plus the set of node ids. */
function buildIndexes(edges: ReportingRoute[]) {
  const parentOf = new Map<string, string>();       // child -> parent
  const childrenByParent = new Map<string, string[]>(); // parent -> children
  const edgeByChild = new Map<string, ReportingRoute>(); // child -> edge parent->child
  const nodeIds = new Set<string>();
  for (const edge of edges) {
    nodeIds.add(edge.parent.id);
    nodeIds.add(edge.child.id);
    parentOf.set(edge.child.id, edge.parent.id);
    edgeByChild.set(edge.child.id, edge);
    const siblings = childrenByParent.get(edge.parent.id) ?? [];
    siblings.push(edge.child.id);
    childrenByParent.set(edge.parent.id, siblings);
  }
  return { parentOf, childrenByParent, edgeByChild, nodeIds };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function cumulativeLengths(points: Point[]): { cumulative: number[]; totalLength: number } {
  const cumulative: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1] + dist(points[i - 1], points[i]));
  }
  return { cumulative, totalLength: cumulative[cumulative.length - 1] ?? 0 };
}

function pointAtDistance(points: Point[], cumulative: number[], totalLength: number, d: number): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (d <= 0) return points[0];
  if (d >= totalLength || totalLength <= 0) return points[points.length - 1];
  let acc = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const seg = dist(points[i], points[i + 1]);
    if (acc + seg >= d) {
      const t = (d - acc) / seg;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t,
      };
    }
    acc += seg;
  }
  return points[points.length - 1];
}

/** Nearest common manager of two agents in this chart, or null when they are
 *  in separate trees (no shared ancestor). Walking `a` up to the root and then
 *  walking `b` up returns the first shared ancestor — the lowest common one. */
function findLCA(a: string, b: string, parentOf: Map<string, string>): string | null {
  const ancestors = new Set<string>();
  let cur: string | undefined = a;
  while (cur !== undefined) {
    ancestors.add(cur);
    cur = parentOf.get(cur);
  }
  cur = b;
  while (cur !== undefined) {
    if (ancestors.has(cur)) return cur;
    cur = parentOf.get(cur);
  }
  return null;
}

function isAncestor(ancestor: string, descendant: string, parentOf: Map<string, string>): boolean {
  let cur: string | undefined = descendant;
  while (cur !== undefined) {
    if (cur === ancestor) return true;
    cur = parentOf.get(cur);
  }
  return false;
}

/** Path from `ancestor` down to `descendant` (inclusive both ends), or null. */
function findDownPath(
  ancestor: string,
  descendant: string,
  parentOf: Map<string, string>,
  childrenByParent: Map<string, string[]>,
): string[] | null {
  if (ancestor === descendant) return [ancestor];
  const children = childrenByParent.get(ancestor) ?? [];
  for (const child of children) {
    if (isAncestor(child, descendant, parentOf)) {
      const rest = findDownPath(child, descendant, parentOf, childrenByParent);
      if (rest) return [ancestor, ...rest];
    }
  }
  return null;
}

/** Compute the polyline a light travels from `from` to `to`, reversing the
 *  orthogonal edge points when going up. Returns null when the agents are in
 *  separate trees (caller pulses both cards instead, no line). */
function computeRoute(
  from: string,
  to: string,
  { parentOf, childrenByParent, edgeByChild }: ReturnType<typeof buildIndexes>,
): { points: Point[]; cumulative: number[]; totalLength: number } | null {
  const lca = findLCA(from, to, parentOf);
  if (lca === null) return null; // separate trees

  const points: Point[] = [];

  // Up from `from` to the LCA: each edge's points run parent->child, so reverse.
  let cur = from;
  while (cur !== lca) {
    const parent = parentOf.get(cur);
    const edge = edgeByChild.get(cur);
    if (!parent || !edge) break; // defensive: malformed chart
    for (let i = edge.points.length - 1; i >= 0; i--) points.push(edge.points[i]);
    cur = parent;
  }

  // Down from the LCA to `to`: points run parent->child already.
  const down = findDownPath(lca, to, parentOf, childrenByParent);
  if (down) {
    for (let i = 0; i + 1 < down.length; i++) {
      const edge = edgeByChild.get(down[i + 1]);
      if (edge) for (const p of edge.points) points.push(p);
    }
  }

  // Drop exact consecutive duplicates so joins between segments are clean.
  const deduped: Point[] = [];
  for (const p of points) {
    const last = deduped[deduped.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) deduped.push(p);
  }
  const { cumulative, totalLength } = cumulativeLengths(deduped);
  return { points: deduped, cumulative, totalLength };
}

let nextLightId = 0;

/** Pure route + queue logic for org chart flow lights. Framework-free so it
 *  can be unit-tested without React, the DOM, or a clock. */
export class FlowManager {
  private readonly edges: ReportingRoute[];
  private readonly now: () => number;
  private readonly dedupeMs: number;
  private readonly maxMoving: number;
  private readonly maxWaiting: number;
  private readonly durationMinMs: number;
  private readonly durationMaxMs: number;
  private readonly travelSpeedPxPerMs: number;
  private readonly pulseDurationMs: number;

  private readonly nodeIds: Set<string>;
  private readonly parentOf: Map<string, string>;
  private readonly childrenByParent: Map<string, string[]>;
  private readonly edgeByChild: Map<string, ReportingRoute>;

  private readonly active = new Map<string, ActiveLight>();
  private readonly waiting: QueuedLight[] = [];
  /** from|to|kind -> last offer time, for the 2s dedupe window. */
  private readonly dedupe = new Map<string, number>();
  /** Separate-tree pulses awaiting expiry. */
  private readonly pulses: { agentId: string; expiresAt: number; kind: "out" | "back" }[] = [];

  private id = 0;

  constructor(options: FlowOptions) {
    const {
      edges, now,
      dedupeMs = DEFAULTS.dedupeMs,
      maxMoving = DEFAULTS.maxMoving,
      maxWaiting = DEFAULTS.maxWaiting,
      durationMinMs = DEFAULTS.durationMinMs,
      durationMaxMs = DEFAULTS.durationMaxMs,
      travelSpeedPxPerMs = DEFAULTS.travelSpeedPxPerMs,
      pulseDurationMs = DEFAULTS.pulseDurationMs,
    } = options;
    this.edges = edges;
    this.now = now;
    this.dedupeMs = dedupeMs;
    this.maxMoving = maxMoving;
    this.maxWaiting = maxWaiting;
    this.durationMinMs = durationMinMs;
    this.durationMaxMs = durationMaxMs;
    this.travelSpeedPxPerMs = travelSpeedPxPerMs;
    this.pulseDurationMs = pulseDurationMs;
    const indexes = buildIndexes(edges);
    this.nodeIds = indexes.nodeIds;
    this.parentOf = indexes.parentOf;
    this.childrenByParent = indexes.childrenByParent;
    this.edgeByChild = indexes.edgeByChild;
  }

  /** Route a light would take from `from` to `to`, or null for separate trees.
   *  Used by the UI layer for reduced-motion flashes (no travelling light). */
  routeFor(from: string, to: string): { points: Point[]; totalLength: number } | null {
    if (!from || !to || from === to) return null;
    if (!this.nodeIds.has(from) || !this.nodeIds.has(to)) return null;
    return computeRoute(from, to, {
      parentOf: this.parentOf,
      childrenByParent: this.childrenByParent,
      edgeByChild: this.edgeByChild,
      nodeIds: this.nodeIds,
    });
  }

  /** Called by the UI layer on each org flow hint. Idempotent per event: no
   *  backlog replay, and the same from/to/kind within the dedupe window is one
   *  light. Unknown agents and same-agent hints are ignored. */
  offer(hint: OrgFlowHint, now: number = this.now()): void {
    const { fromAgentId: from, toAgentId: to, kind } = hint;
    if (!from || !to || from === to) return;
    if (!this.nodeIds.has(from) || !this.nodeIds.has(to)) return; // unknown agent

    const key = `${from}\0${to}\0${kind}`;
    const last = this.dedupe.get(key);
    if (last !== undefined && now - last < this.dedupeMs) return;
    this.dedupe.set(key, now);

    const route = computeRoute(from, to, {
      parentOf: this.parentOf,
      childrenByParent: this.childrenByParent,
      edgeByChild: this.edgeByChild,
      nodeIds: this.nodeIds,
    });
    if (route === null) {
      // Separate trees: pulse both cards, no new line.
      const expiresAt = now + this.pulseDurationMs;
      this.pulses.push({ agentId: from, expiresAt, kind });
      this.pulses.push({ agentId: to, expiresAt, kind });
      return;
    }

    const duration = Math.min(
      this.durationMaxMs,
      Math.max(this.durationMinMs, route.totalLength / this.travelSpeedPxPerMs),
    );
    const light: QueuedLight = {
      id: String(++this.id),
      kind,
      points: route.points,
      cumulative: route.cumulative,
      totalLength: route.totalLength,
      duration,
      fromAgentId: from,
      toAgentId: to,
      startTime: now,
    };
    if (this.active.size < this.maxMoving) {
      this.active.set(light.id, light);
    } else {
      this.waiting.push(light);
      if (this.waiting.length > this.maxWaiting) this.waiting.shift(); // drop oldest
    }
  }

  /** Advance the clock, promote queued lights, expire finished ones and
   *  pulses. Returns the lights and pulses to render at `now`. */
  tick(now: number = this.now()): { lights: FlowLight[]; pulses: FlowPulse[] } {
    // Stale dedupe entries fall out of the window so a repeated hint later is
    // a fresh light, not forever suppressed.
    for (const [key, t] of this.dedupe) {
      if (now - t >= this.dedupeMs) this.dedupe.delete(key);
    }

    // Finish lights whose duration elapsed.
    for (const id of this.active.keys()) {
      const light = this.active.get(id)!;
      if (now - light.startTime >= light.duration) this.active.delete(id);
    }

    // Promote from the waiting queue as slots free up.
    while (this.active.size < this.maxMoving && this.waiting.length > 0) {
      const queued = this.waiting.shift()!;
      queued.startTime = now;
      this.active.set(queued.id, queued);
    }

    // Expire pulses.
    const survivors = this.pulses.filter((p) => now < p.expiresAt);
    this.pulses.length = 0;
    this.pulses.push(...survivors);

    const lights: FlowLight[] = [];
    for (const light of this.active.values()) {
      const progress = Math.min(1, (now - light.startTime) / light.duration);
      const { x, y } = pointAtDistance(light.points, light.cumulative, light.totalLength, progress * light.totalLength);
      lights.push({ id: light.id, kind: light.kind, x, y, progress, fromAgentId: light.fromAgentId, toAgentId: light.toAgentId });
    }
    return {
      lights,
      pulses: this.pulses.map((p) => ({ agentId: p.agentId, kind: p.kind })),
    };
  }

  /** Clear everything — used when the tab is hidden so no animation loop keeps
   *  running and no light survives into the next visible frame. */
  clear(): void {
    this.active.clear();
    this.waiting.length = 0;
    this.pulses.length = 0;
    this.dedupe.clear();
  }

  /** Read-only counts, useful for asserting queue behaviour in tests. */
  get size() { return this.active.size; }
  get waitingSize() { return this.waiting.length; }
}

export interface DemoHints {
  /** Down the first reporting line: out, colour 1, solid dot. */
  direct: OrgFlowHint;
  /** Up the same line: back, colour 2, ring. */
  back: OrgFlowHint;
  /** Up to a nearest common manager above both parents, then down. */
  crossTeam?: OrgFlowHint;
  /** Two agents with no common manager: pulse both cards, no line. */
  separateTrees?: OrgFlowHint;
}

/** Pick demo hint pairs from real chart edges for the dev demo and the
 *  Storybook story. Pure so both entry points show the same things: a direct
 *  line down and up, a cross-team route that climbs above both parents, and
 *  two agents in separate trees when the chart has them. */
export function pickDemoHints(edges: ReportingRoute[]): DemoHints | null {
  if (edges.length === 0) return null;
  const { parentOf } = buildIndexes(edges);
  const first = edges[0];
  const hints: DemoHints = {
    direct: { kind: "out", fromAgentId: first.parent.id, toAgentId: first.child.id },
    back: { kind: "back", fromAgentId: first.child.id, toAgentId: first.parent.id },
  };

  for (let i = 0; i < edges.length && !hints.crossTeam; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i].child.id;
      const b = edges[j].child.id;
      if (a === b) continue;
      const parentA = parentOf.get(a);
      const parentB = parentOf.get(b);
      if (parentA === undefined || parentB === undefined || parentA === parentB) continue;
      const lca = findLCA(a, b, parentOf);
      // Cross-team means the route climbs above both managers before descending.
      if (lca === null || lca === parentA || lca === parentB) continue;
      hints.crossTeam = { kind: "out", fromAgentId: a, toAgentId: b };
      break;
    }
  }

  for (let i = 0; i < edges.length && !hints.separateTrees; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i].child.id;
      const b = edges[j].child.id;
      if (a === b) continue;
      if (findLCA(a, b, parentOf) === null) {
        hints.separateTrees = { kind: "out", fromAgentId: a, toAgentId: b };
        break;
      }
    }
  }

  return hints;
}
