import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { LiveEvent } from "@paperclipai/shared";
import {
  __liveUpdatesTestUtils,
  type CompanyLiveEventHandler,
} from "@/context/LiveUpdatesProvider";
import { FlowLayer, FlowLegend } from "@/pages/org-chart/FlowLayer";
import { pickDemoHints, type OrgFlowHint } from "@/pages/org-chart/flow";
import type { ReportingRoute } from "@/pages/org-chart/layout";

// The subscription context is not exported directly; the test-utils object is
// the module's supported way to reach it (same as the provider's own tests).
const { LiveEventSubscriptionContext } = __liveUpdatesTestUtils;

const point = (x: number, y: number) => ({ x, y });
const edge = (parentId: string, childId: string, points: { x: number; y: number }[]): ReportingRoute => ({
  parent: { id: parentId } as never,
  child: { id: childId } as never,
  points,
  path: "",
});

const CARD_W = 130;
const CARD_H = 48;

// Two trees sharing Alex as the nearest common manager, plus a separate tree
// rooted at Pippa: everything the flow lights can do on one canvas.
const DEMO_NODES = [
  { id: "agent-alex", name: "Alex", x: 330, y: 16 },
  { id: "agent-ray", name: "Ray", x: 120, y: 170 },
  { id: "agent-quinn", name: "Quinn", x: 540, y: 170 },
  { id: "agent-iris", name: "Iris", x: 60, y: 330 },
  { id: "agent-morgan", name: "Morgan", x: 500, y: 330 },
  { id: "agent-pippa", name: "Pippa", x: 640, y: 60 },
  { id: "agent-sam", name: "Sam", x: 640, y: 200 },
];

const DEMO_EDGES: ReportingRoute[] = [
  edge("agent-alex", "agent-ray", [point(395, 64), point(185, 64), point(185, 170)]),
  edge("agent-ray", "agent-iris", [point(185, 218), point(185, 270), point(125, 270), point(125, 330)]),
  edge("agent-alex", "agent-quinn", [point(395, 64), point(605, 64), point(605, 170)]),
  edge("agent-quinn", "agent-morgan", [point(605, 218), point(605, 270), point(565, 270), point(565, 330)]),
  edge("agent-pippa", "agent-sam", [point(705, 108), point(705, 200)]),
];

function toPath(points: { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
}

const SEQUENCE_STEP_MS = 2200;
const PULSE_DURATION_MS = 1400; // mirrors --org-flow-pulse-duration
const LOOP_MS = 9500;

interface DemoLiveEventsProps {
  hints: readonly OrgFlowHint[];
  loopMs?: number;
  children: ReactNode;
}

/** Stands in for the LiveUpdates socket: fires the given org flow hints
 *  through the same subscription context FlowLayer reads in production. */
function DemoLiveEvents({ hints, loopMs, children }: DemoLiveEventsProps) {
  const subscription = useMemo(() => {
    const handlers = new Set<CompanyLiveEventHandler>();
    return {
      subscribe(handler: CompanyLiveEventHandler) {
        handlers.add(handler);
        const timers: number[] = [];
        const fire = (hint: OrgFlowHint, delay: number) => {
          timers.push(
            window.setTimeout(() => {
              const event = { type: "activity.logged", payload: { orgFlow: hint } } as unknown as LiveEvent;
              for (const registered of [...handlers]) registered(event);
            }, delay),
          );
        };
        const runSequence = () => hints.forEach((hint, index) => fire(hint, index * SEQUENCE_STEP_MS));
        runSequence();
        const interval = loopMs ? window.setInterval(runSequence, loopMs) : null;
        return () => {
          for (const timer of timers) window.clearTimeout(timer);
          if (interval !== null) window.clearInterval(interval);
        };
      },
    };
  }, [hints, loopMs]);
  return (
    <LiveEventSubscriptionContext.Provider value={subscription}>
      {children}
    </LiveEventSubscriptionContext.Provider>
  );
}

function FlowLightsChart({ forceReducedMotion = false }: { forceReducedMotion?: boolean }) {
  const [pulsedAgentIds, setPulsedAgentIds] = useState<Map<string, "out" | "back">>(new Map());
  const pulseTimeoutsRef = useRef<number[]>([]);
  useEffect(() => {
    const timeouts = pulseTimeoutsRef.current;
    return () => {
      for (const timeout of timeouts) window.clearTimeout(timeout);
    };
  }, []);
  const handlePulse = useCallback((agentIds: string[], kind: "out" | "back") => {
    setPulsedAgentIds((previous) => {
      const next = new Map(previous);
      for (const id of agentIds) next.set(id, kind);
      return next;
    });
    for (const id of agentIds) {
      pulseTimeoutsRef.current.push(window.setTimeout(() => {
        setPulsedAgentIds((previous) => {
          const next = new Map(previous);
          next.delete(id);
          return next;
        });
      }, PULSE_DURATION_MS));
    }
  }, []);
  const demoHints = useMemo(() => pickDemoHints(DEMO_EDGES), []);
  const hintList = useMemo(
    () => demoHints
      ? [
          demoHints.direct,
          demoHints.back,
          ...(demoHints.crossTeam ? [demoHints.crossTeam] : []),
          ...(demoHints.separateTrees ? [demoHints.separateTrees] : []),
        ]
      : [],
    [demoHints],
  );

  return (
    <DemoLiveEvents hints={hintList} loopMs={LOOP_MS}>
      <div
        className="relative overflow-hidden rounded-xl border border-border bg-background"
        style={{ width: 800, height: 420 }}
      >
        <svg className="absolute inset-0" width="800" height="420" aria-hidden>
          {DEMO_EDGES.map((route) => (
            <path
              key={`${route.parent.id}-${route.child.id}`}
              d={toPath(route.points)}
              className="org-reporting-edge"
              fill="none"
            />
          ))}
          <FlowLayer edges={DEMO_EDGES} onPulse={handlePulse} forceReducedMotion={forceReducedMotion} />
        </svg>
        {DEMO_NODES.map((node) => (
          <div
            key={node.id}
            className="org-chart-agent-card absolute flex items-center justify-center rounded-lg border border-border bg-background text-sm"
            data-org-flow-pulse={pulsedAgentIds.has(node.id) ? "" : undefined}
            data-org-flow-pulse-kind={pulsedAgentIds.get(node.id) || undefined}
            style={{ left: node.x, top: node.y, width: CARD_W, height: CARD_H }}
          >
            {node.name}
          </div>
        ))}
        <FlowLegend className="absolute bottom-2 left-2" />
      </div>
    </DemoLiveEvents>
  );
}

const meta = {
  id: "agents-org-chart-flow-lights",
  title:
    "Agents and reusable capabilities/Hiring, configuration, and organization/Org chart flow lights",
  component: FlowLightsChart,
  parameters: {
    layout: "centered",
    paperclip: {
      capabilities: ["agents/organization"],
      status: "current",
      implementation: "prototype",
      boundary: "static",
      notes:
        "Demo for the org chart flow lights: both colours on a direct line, a cross-team route through the nearest common manager, separate-tree card border pulses, and a reduced-motion variant that flashes the route line instead of travelling lights. The same sequence ships as the dev-only ?orgFlow=demo and ?orgFlow=demo-reduced URL params on the production org chart.",
    },
  },
} satisfies Meta<typeof FlowLightsChart>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Animated lights: both colours on a direct line, a cross-team route through
 *  the nearest common manager, and separate-tree card border pulses. */
export const AnimatedLights: Story = {};

/** Reduced motion: no travelling lights — the route line takes the colour and
 *  fades, and separate trees still pulse both card borders. */
export const ReducedMotion: Story = { args: { forceReducedMotion: true } };
