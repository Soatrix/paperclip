// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCompanyLiveEvent } from "@/context/LiveUpdatesProvider";
import { FlowLayer } from "./FlowLayer";
import type { ReportingRoute } from "./layout";

// useCompanyLiveEvent no-ops without a LiveEventSubscriptionContext.Provider, so
// mock it as a vi.fn so tests can capture and invoke the registered handler.
vi.mock("@/context/LiveUpdatesProvider", () => ({
  useCompanyLiveEvent: vi.fn(),
}));

const mockUseCompanyLiveEvent = useCompanyLiveEvent as unknown as ReturnType<typeof vi.fn>;

const p = (x: number, y: number) => ({ x, y });
const route = (
  parentId: string,
  childId: string,
  points: { x: number; y: number }[],
  status = "running",
): ReportingRoute => ({
  parent: { id: parentId, status } as never,
  child: { id: childId, status } as never,
  points,
  path: "",
});

const rafs: Array<(t: number) => void> = [];
let now = 0;

beforeEach(() => {
  rafs.length = 0;
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    rafs.push(cb);
    return 0 as unknown as number;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("performance", { now: () => now });
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockUseCompanyLiveEvent.mockClear();
});

function renderFlowLayer(props: Parameters<typeof FlowLayer>[0]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<FlowLayer {...props} />);
  });
  return { container, root, unmount: () => root.unmount() };
}

function deliver(orgFlow: { kind: "out" | "back"; fromAgentId: string; toAgentId: string }) {
  const handler = mockUseCompanyLiveEvent.mock.calls[0]![0] as (event: unknown) => void;
  act(() => {
    handler({ type: "activity.logged", payload: { orgFlow } });
  });
}

function flushFrame() {
  act(() => {
    rafs.splice(0).forEach((cb) => cb(now));
  });
}

it("subscribes to activity.logged events on the shared socket", () => {
  renderFlowLayer({ edges: [] });
  expect(mockUseCompanyLiveEvent).toHaveBeenCalledTimes(1);
});

it("renders a travelling light for an out hint on a direct reporting line", () => {
  const onPulse = vi.fn();
  const { container, unmount } = renderFlowLayer({
    edges: [route("ceo", "mgr", [p(100, 100), p(100, 140), p(160, 140), p(160, 200), p(160, 200)])],
    matchingAgentIds: new Set(["ceo", "mgr"]),
    onPulse,
  });

  deliver({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" });
  flushFrame();

  const circle = container.querySelector("circle.org-flow-light");
  expect(circle).not.toBeNull();
  expect(circle?.getAttribute("cx")).toBe("100");
  expect(circle?.getAttribute("cy")).toBe("100");
  expect(circle?.classList.contains("org-flow-light--out")).toBe(true);
  expect(onPulse).not.toHaveBeenCalled();
  unmount();
});

it("renders a ring for a back hint and pulses separate trees without a line", () => {
  const onPulse = vi.fn();
  const { container, unmount } = renderFlowLayer({
    edges: [
      route("ceo-a", "mgr-a", [p(100, 100), p(160, 100)]),
      route("ceo-b", "mgr-b", [p(500, 100), p(560, 100)]),
    ],
    onPulse,
  });

  deliver({ kind: "back", fromAgentId: "mgr-a", toAgentId: "mgr-b" });
  flushFrame();

  expect(container.querySelector("circle.org-flow-light")).toBeNull();
  expect(onPulse).toHaveBeenCalledWith(["mgr-a", "mgr-b"], "back");
  unmount();
});

it("clears lights when the tab is hidden", () => {
  const { container, unmount } = renderFlowLayer({
    edges: [route("ceo", "mgr", [p(0, 0), p(100, 0)])],
  });

  deliver({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" });
  flushFrame();
  expect(container.querySelector("circle.org-flow-light")).not.toBeNull();

  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  try {
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(container.querySelector("circle.org-flow-light")).toBeNull();
    expect(container.querySelector("path.org-flow-flash")).toBeNull();
  } finally {
    delete (document as unknown as { hidden?: unknown }).hidden;
    delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  }
  unmount();
});

it("under reduced motion flashes the route line instead of a travelling light", () => {
  const onPulse = vi.fn();
  const { container, unmount } = renderFlowLayer({
    edges: [route("ceo", "mgr", [p(0, 0), p(100, 0)])],
    forceReducedMotion: true,
    onPulse,
  });

  deliver({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" });
  flushFrame();

  // No travelling light; the route line takes the colour and fades instead.
  expect(container.querySelector("circle.org-flow-light")).toBeNull();
  const flash = container.querySelector("path.org-flow-flash");
  expect(flash).not.toBeNull();
  expect(flash?.getAttribute("d")).toContain("100");

  // Separate trees still pulse both card borders, without a line.
  deliver({ kind: "back", fromAgentId: "ceo", toAgentId: "stranger" });
  flushFrame();
  expect(onPulse).toHaveBeenCalledWith(["ceo", "stranger"], "back");

  // The flash is gone after --org-flow-flash-duration (900ms).
  now += 1000;
  flushFrame();
  expect(container.querySelector("path.org-flow-flash")).toBeNull();
  unmount();
});

it("does not render a light when the event carries no org flow hint", () => {
  const onPulse = vi.fn();
  const { container, unmount } = renderFlowLayer({
    edges: [route("ceo", "mgr", [p(0, 0), p(100, 0)])],
    onPulse,
  });
  const handler = mockUseCompanyLiveEvent.mock.calls[0]![0] as (event: unknown) => void;

  // Other activity on the shared socket never produces a light.
  act(() => {
    handler({ type: "activity.logged", payload: { other: true } });
  });
  act(() => {
    handler({ type: "heartbeat.run.progress", payload: {} });
  });
  // A hint missing an endpoint is ignored too.
  act(() => {
    handler({ type: "activity.logged", payload: { orgFlow: { kind: "out", fromAgentId: "ceo" } } });
  });
  flushFrame();

  expect(container.querySelector("circle.org-flow-light")).toBeNull();
  expect(container.querySelector("path.org-flow-flash")).toBeNull();
  expect(onPulse).not.toHaveBeenCalled();
  unmount();
});

it("pulses with the 'out' kind for out hints on separate trees", () => {
  const onPulse = vi.fn();
  const { container, unmount } = renderFlowLayer({
    edges: [
      route("ceo-a", "mgr-a", [p(100, 100), p(160, 100)]),
      route("ceo-b", "mgr-b", [p(500, 100), p(560, 100)]),
    ],
    onPulse,
  });

  deliver({ kind: "out", fromAgentId: "mgr-a", toAgentId: "mgr-b" });
  flushFrame();

  expect(container.querySelector("circle.org-flow-light")).toBeNull();
  expect(onPulse).toHaveBeenCalledWith(["mgr-a", "mgr-b"], "out");
  unmount();
});

it("does not re-pulse the same agents on subsequent frames", () => {
  const onPulse = vi.fn();
  const { container, unmount } = renderFlowLayer({
    edges: [
      route("ceo-a", "mgr-a", [p(100, 100), p(160, 100)]),
      route("ceo-b", "mgr-b", [p(500, 100), p(560, 100)]),
    ],
    onPulse,
  });

  deliver({ kind: "back", fromAgentId: "mgr-a", toAgentId: "mgr-b" });
  flushFrame();
  expect(onPulse).toHaveBeenCalledTimes(1);

  // A second frame with no new hints should not re-pulse.
  flushFrame();
  expect(onPulse).toHaveBeenCalledTimes(1);
  unmount();
});

it("keeps a moving light when an org refetch changes only node status", () => {
  const edgesRunning = [route("ceo", "mgr", [p(0, 0), p(100, 0)], "running")];
  const edgesIdle = [route("ceo", "mgr", [p(0, 0), p(100, 0)], "idle")];

  const { container, root, unmount } = renderFlowLayer({
    edges: edgesRunning,
  });

  // A light is in flight on the line.
  deliver({ kind: "out", fromAgentId: "ceo", toAgentId: "mgr" });
  flushFrame();
  expect(container.querySelector("circle.org-flow-light")).not.toBeNull();

  // LiveUpdatesProvider refetches the org tree on agent.status: same lines,
  // new LayoutNode objects whose status changed. The light must survive.
  act(() => {
    root.render(<FlowLayer edges={edgesIdle} />);
  });
  flushFrame();

  expect(container.querySelector("circle.org-flow-light")).not.toBeNull();
  unmount();
});
