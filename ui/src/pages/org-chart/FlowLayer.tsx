import { useCallback, useEffect, useRef, useState } from "react";
import { type LiveEvent } from "@paperclipai/shared";
import { cn } from "@/lib/utils";
import { useCompanyLiveEvent } from "@/context/LiveUpdatesProvider";
import { usePageVisibility } from "@/lib/page-visibility";
import type { ReportingRoute } from "./layout";
import { FlowManager, pickDemoHints, type OrgFlowHint, type FlowLight } from "./flow";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const FLASH_DURATION_MS = 900; // mirrors --org-flow-flash-duration

interface Flash {
  points: { x: number; y: number }[];
  kind: "out" | "back";
  startedAt: number;
}

function pointsToPath(points: { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
}

function flowColor(kind: "out" | "back"): string {
  return kind === "out" ? "var(--org-flow-out-color)" : "var(--org-flow-back-color)";
}

function readSizeToken(name: string, fallback: number): number {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name);
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface FlowLayerProps {
  edges: ReportingRoute[];
  /** When set, lights travelling on lines that don't connect two matching agents are dimmed. */
  matchingAgentIds?: ReadonlySet<string>;
  /** Fired when a hint lands on agents in separate trees (pulse both card borders, no line). */
  onPulse?: (agentIds: string[], kind: "out" | "back") => void;
  /** Dev demo / Storybook: run a scripted sequence of hints through the real handler. */
  demo?: boolean;
  /** Dev demo / Storybook: force the reduced-motion rendering regardless of the OS setting. */
  forceReducedMotion?: boolean;
  /** Zoom factor of the SVG group. Lights are drawn in screen space (r / zoom) so they stay
   *  the same on-screen size at any zoom, and transform-box/fill-box keeps them on the line. */
  zoom?: number;
}

/** Draws travelling flow lights on the org chart's reporting lines.
 *
 * Consumes `activity.logged` events carrying an `orgFlow` hint off the shared
 * LiveUpdates socket (no new connection). The pure route + queue logic lives
 * in ./flow; this layer owns the animation frame loop, visibility pausing,
 * reduced-motion flashes and rendering.
 */
export function FlowLayer({ edges, matchingAgentIds, onPulse, demo, forceReducedMotion, zoom = 1 }: FlowLayerProps) {
  const reducedMotion =
    forceReducedMotion ||
    (typeof window !== "undefined" && window.matchMedia && window.matchMedia(REDUCED_MOTION).matches);
  const { visible } = usePageVisibility();
  const onPulseRef = useRef(onPulse);
  onPulseRef.current = onPulse;

  const lightSize = readSizeToken("--org-flow-light-size", 7);
  const lightRingWidth = readSizeToken("--org-flow-light-ring-width", 2);

  const flowRef = useRef<FlowManager>(new FlowManager({ edges, now: () => performance.now() }));
  const prevEdgesRef = useRef<string | null>(null);
  // Compare only the lines' geometry and endpoint ids, not the LayoutNode
  // content. LayoutNode carries `status`, which changes on every agent.status
  // event without moving a line; an org refetch must not wipe in-flight lights
  // just because an agent started or stopped.
  const edgesSerial = JSON.stringify(edges, (key, value) => {
    if ((key === "parent" || key === "child") && value?.id) return value.id;
    return value;
  });
  useEffect(() => {
    // Relayout resets in-flight lights; the chart geometry changed underneath them.
    // Rebuild only when the lines actually changed, not on identity changes from
    // a refetch (and not on status-only changes to the nodes).
    if (prevEdgesRef.current === edgesSerial) return;
    prevEdgesRef.current = edgesSerial;
    flowRef.current = new FlowManager({ edges, now: () => performance.now() });
  }, [edges, edgesSerial]);

  const frameRef = useRef<number | null>(null);
  const lightsRef = useRef<FlowLight[]>([]);
  const flashesRef = useRef<Flash[]>([]);
  const prevPulseRef = useRef<Set<string>>(new Set());
  const [, setVersion] = useState(0);

  const schedule = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(step);
  }, []);

  const step = useCallback(
    (time: number) => {
      const t = performance.now();
      const { lights, pulses } = flowRef.current.tick(t);
      lightsRef.current = lights;

      const pulseSet = new Set(pulses.map((p) => `${p.kind}:${p.agentId}`));
      const newlyPulsed = pulses.filter((p) => !prevPulseRef.current.has(`${p.kind}:${p.agentId}`));
      prevPulseRef.current = pulseSet;
      const byKind = new Map<"out" | "back", string[]>();
      for (const p of newlyPulsed) {
        const ids = byKind.get(p.kind) ?? [];
        ids.push(p.agentId);
        byKind.set(p.kind, ids);
      }
      if (onPulseRef.current) {
        for (const [kind, ids] of byKind) {
          onPulseRef.current(ids, kind);
        }
      }

      flashesRef.current = flashesRef.current.filter((f) => t - f.startedAt < FLASH_DURATION_MS);

      const hasWork =
        lights.length > 0 ||
        flowRef.current.waitingSize > 0 ||
        flashesRef.current.length > 0 ||
        pulseSet.size > 0;

      // Repaint even on the final tick: when the last light or flash expires
      // here, the refs are already empty but the DOM still shows the previous
      // frame. Without this render the expired element stays on screen until
      // the next event; this render removes it and the loop then stops.
      setVersion((v) => v + 1);

      if (hasWork) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        frameRef.current = null;
      }
    },
    [onPulseRef],
  );

  // Keep the loop running whenever there is work; never spin while idle.
  useEffect(() => {
    schedule();
    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [schedule]);

  // Clear everything when the tab is hidden so no loop or light survives it.
  useEffect(() => {
    if (!visible) {
      flowRef.current.clear();
      lightsRef.current = [];
      flashesRef.current = [];
      prevPulseRef.current = new Set();
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      setVersion((v) => v + 1);
    }
  }, [visible]);

  const handleEvent = useCallback(
    (event: LiveEvent) => {
      if (event.type !== "activity.logged") return;
      const payload = event.payload as Record<string, unknown>;
      const orgFlow = payload?.orgFlow as OrgFlowHint | undefined;
      if (!orgFlow || !orgFlow.fromAgentId || !orgFlow.toAgentId) return;

      const t = performance.now();

      if (reducedMotion) {
        // No travelling lights: flash the route line instead. Separate trees
        // still pulse both card borders, just without a line.
        const route = flowRef.current.routeFor(orgFlow.fromAgentId, orgFlow.toAgentId);
        if (!route) {
          if (onPulseRef.current) onPulseRef.current([orgFlow.fromAgentId, orgFlow.toAgentId], orgFlow.kind);
          return;
        }
        flashesRef.current = [
          ...flashesRef.current.filter((f) => t - f.startedAt < FLASH_DURATION_MS),
          { points: route.points, kind: orgFlow.kind, startedAt: t },
        ];
        schedule();
        return;
      }

      flowRef.current.offer(orgFlow, t);
      schedule();
    },
    [reducedMotion],
  );

  // Subscribe to the shared socket exactly once. Calling it at the top level
  // (not inside a useEffect) keeps hook dispatch valid. The page-visibility
  // snapshot is referentially stable, so FlowLayer mounts without a
  // tear-check re-render that would otherwise double-register the handler.
  useCompanyLiveEvent(handleEvent);

  // Dev demo / Storybook: script a repeating sequence through the real event
  // handler so the demo exercises exactly what production exercises. Hints are
  // picked from the live chart edges: direct down, back up, cross-team through
  // the nearest common manager, separate-tree card pulses.
  useEffect(() => {
    if (!demo) return;
    const demoHints = pickDemoHints(edges);
    if (!demoHints) return;
    const timers: number[] = [];
    const fire = (hint: OrgFlowHint, delay: number) => {
      timers.push(
        window.setTimeout(() => {
          handleEvent({ type: "activity.logged", payload: { orgFlow: hint } } as unknown as LiveEvent);
        }, delay),
      );
    };
    const runSequence = () => {
      fire(demoHints.direct, 0);
      fire(demoHints.back, 2200);
      if (demoHints.crossTeam) fire(demoHints.crossTeam, 4400);
      if (demoHints.separateTrees) fire(demoHints.separateTrees, 6600);
    };
    runSequence();
    const interval = window.setInterval(runSequence, 9500);
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [demo, edges, handleEvent]);

  const now = performance.now();
  const lights = lightsRef.current;

  return (
    <>
      {/* Travelling lights: one circle per in-flight light, solid dot = out, ring = back. */}
      {lights.map((light) => {
        const dimmed =
          matchingAgentIds != null &&
          !(matchingAgentIds.has(light.fromAgentId) && matchingAgentIds.has(light.toAgentId));
        const r =
          light.kind === "out" ? lightSize : lightSize + lightRingWidth;
        return (
          <circle
            key={light.id}
            className={cn(
              "org-flow-light",
              light.kind === "out" ? "org-flow-light--out" : "org-flow-light--back",
              dimmed ? "org-flow-light--dimmed" : undefined,
            )}
            cx={light.x}
            cy={light.y}
            r={r / zoom}
            aria-hidden="true"
          />
        );
      })}
      {/* Reduced-motion route flashes: coloured line overlay that fades out. */}
      {flashesRef.current.map((flash, index) => {
        const progress = Math.min(1, (now - flash.startedAt) / FLASH_DURATION_MS);
        return (
          <path
            key={`flash-${index}`}
            d={pointsToPath(flash.points)}
            fill="none"
            className="org-flow-flash"
            aria-hidden="true"
            style={{
              stroke: flowColor(flash.kind),
              strokeOpacity: String(Math.max(0, 1 - progress)),
            }}
          />
        );
      })}
    </>
  );
}

/** Small on-chart legend: real text naming both colours and the running tint,
 *  with the dot/ring shapes shown beside their labels (never colour alone). */
export function FlowLegend({ className }: { className?: string }) {
  return (
    <div className={cn("org-flow-legend pointer-events-none select-none", className)}>
      <span className="org-flow-legend__item">
        <span className="org-flow-legend__shape org-flow-legend__shape--out" aria-hidden="true" />
        Handing work out — blue
      </span>
      <span className="org-flow-legend__item">
        <span className="org-flow-legend__shape org-flow-legend__shape--back" aria-hidden="true" />
        Reporting back — violet
      </span>
      <span className="org-flow-legend__item">
        <span className="org-flow-legend__shape org-flow-legend__shape--tint" aria-hidden="true" />
        Working — violet tint
      </span>
    </div>
  );
}
