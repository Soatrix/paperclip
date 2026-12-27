// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Agent } from "@paperclipai/shared";
import type { OrgNode } from "@/api/agents";
import { ToastProvider } from "@/context/ToastContext";
import { useCompanyLiveEvent } from "@/context/LiveUpdatesProvider";
import { OrgChart } from "../OrgChart";

// FlowLayer subscribes to the shared socket through this hook; mock it so the
// test can deliver a realistic activity.logged event into the real FlowLayer
// inside the real OrgChart (same shape as FlowLayer.test.tsx).
vi.mock("@/context/LiveUpdatesProvider", () => ({
  useCompanyLiveEvent: vi.fn(),
}));

// OrgChart reads company/breadcrumb state through hooks; mock them so the test
// renders the chart without providers that would fetch company list data.
vi.mock("@/context/CompanyContext", () => ({
  useCompany: vi.fn(() => companyValue as never),
}));
vi.mock("@/context/BreadcrumbContext", () => ({
  useBreadcrumbs: vi.fn(() => breadcrumbValue as never),
}));

// The chart navigates on card clicks; stub the router so the test only
// exercises the chart and its pulse wiring.
vi.mock("@/lib/router", () => ({
  Link: ({ to, children }: { to: string; children?: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  Navigate: () => null,
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: "/", search: "", hash: "" }),
  useParams: () => ({}),
}));

// AgentCharacter pulls in the cliplab player; stub it so trees with reporting
// lines render without it.
vi.mock("@/components/AgentCharacter", () => ({
  AgentCharacter: ({ agent }: { agent?: { id?: string } }) => (
    <span data-testid="agent-character" data-agent-id={String(agent?.id ?? "")} />
  ),
}));

const mockUseCompanyLiveEvent = useCompanyLiveEvent as unknown as ReturnType<typeof vi.fn>;

const rafs: Array<(t: number) => void> = [];

beforeEach(() => {
  rafs.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    rafs.push(cb);
    return 0 as unknown as number;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockUseCompanyLiveEvent.mockClear();
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const companyValue: any = {
  companies: [],
  selectedCompanyId: "company-1",
  selectedCompany: null,
  selectionSource: "stored",
  loading: false,
  error: null,
  companyListUnavailable: false,
  retryCompanies: vi.fn(),
  setSelectedCompanyId: vi.fn(),
  reloadCompanies: vi.fn(),
  createCompany: vi.fn(),
};

const breadcrumbValue: any = {
  breadcrumbs: [],
  setBreadcrumbs: vi.fn(),
  breadcrumbToolbar: null,
  setBreadcrumbToolbar: vi.fn(),
  breadcrumbPanelControl: null,
  setBreadcrumbPanelControl: vi.fn(),
  mobileToolbar: null,
  setMobileToolbar: vi.fn(),
};

const agent = (id: string, name: string): Agent =>
  ({ id, name, role: "member", status: "idle", adapterType: "claude_local", adapterConfig: {} } as unknown as Agent);

const node = (id: string, name: string, reports: OrgNode[] = []): OrgNode => ({
  id,
  name,
  role: "member",
  status: "idle",
  reports,
});

function renderOrgChart(orgTree: OrgNode[], agents: Agent[]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const controlsContainer = document.createElement("div");
  document.body.appendChild(controlsContainer);
  const root = createRoot(container);
  act(() => {
    root.render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <OrgChart orgTree={orgTree} agents={agents} embedded controlsContainer={controlsContainer} />
        </QueryClientProvider>
      </ToastProvider>
    );
  });
  // Flush the animation frames FlowLayer schedules on mount so the first
  // delivered hint gets its own fresh frame.
  act(() => {
    rafs.splice(0).forEach((cb) => cb(Date.now()));
  });
  const handler = mockUseCompanyLiveEvent.mock.calls[0]![0] as (event: unknown) => void;
  return { container, handler, unmount: () => root.unmount() };
}

/** Deliver one live event into the chart and drive the animation frame so FlowLayer processes it. */
function deliver(handler: (event: unknown) => void, orgFlow: { kind: "out" | "back"; fromAgentId: string; toAgentId: string }) {
  act(() => {
    handler({ type: "activity.logged", payload: { orgFlow } });
  });
  act(() => {
    rafs.splice(0).forEach((cb) => cb(Date.now()));
  });
}

function pulsedCards(container: HTMLElement) {
  return container.querySelectorAll("[data-org-card][data-org-flow-pulse]");
}

it("pulses both cards of separate-tree agents on an out hint, then clears", () => {
  // Each manager leads their own subtree (so they appear in the chart's
  // edges and are recognised by FlowManager) but the two trees share no
  // common ancestor, so a hint between them pulses both card borders.
  const orgTree = [
    node("mgr-a", "Mgr A", [node("child-a", "Child A")]),
    node("mgr-b", "Mgr B", [node("child-b", "Child B")]),
  ];
  const { container, handler, unmount } = renderOrgChart(orgTree, [
    agent("mgr-a", "Mgr A"),
    agent("child-a", "Child A"),
    agent("mgr-b", "Mgr B"),
    agent("child-b", "Child B"),
  ]);

  // No route exists between the two trees, so the hint pulses both card borders.
  deliver(handler, { kind: "out", fromAgentId: "mgr-a", toAgentId: "mgr-b" });

  expect(pulsedCards(container)).toHaveLength(2);
  expect(container.querySelectorAll('[data-org-flow-pulse-kind="out"]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-org-flow-pulse-kind="back"]')).toHaveLength(0);

  // --org-flow-pulse-duration (1400ms, the fallback when the CSS token is not
  // loaded in the test environment) after the pulse the class clears from both cards.
  // Advance fake timers instead of waiting on the real clock (policy limit: 1000 ms).
  act(() => {
    vi.advanceTimersByTime(1500);
  });
  expect(pulsedCards(container)).toHaveLength(0);
  unmount();
});

it("pulses with the back kind on a back hint", () => {
  const orgTree = [
    node("mgr-a", "Mgr A", [node("child-a", "Child A")]),
    node("mgr-b", "Mgr B", [node("child-b", "Child B")]),
  ];
  const { container, handler, unmount } = renderOrgChart(orgTree, [
    agent("mgr-a", "Mgr A"),
    agent("child-a", "Child A"),
    agent("mgr-b", "Mgr B"),
    agent("child-b", "Child B"),
  ]);

  deliver(handler, { kind: "back", fromAgentId: "mgr-a", toAgentId: "mgr-b" });

  expect(pulsedCards(container)).toHaveLength(2);
  expect(container.querySelectorAll('[data-org-flow-pulse-kind="back"]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-org-flow-pulse-kind="out"]')).toHaveLength(0);
  unmount();
});

it("does not pulse cards for a same-tree hint (a travelling light renders instead)", () => {
  const orgTree = [node("ceo", "CEO", [node("mgr", "Mgr")])];
  const { container, handler, unmount } = renderOrgChart(orgTree, [agent("ceo", "CEO"), agent("mgr", "Mgr")]);

  deliver(handler, { kind: "out", fromAgentId: "ceo", toAgentId: "mgr" });

  expect(container.querySelector("circle.org-flow-light")).not.toBeNull();
  expect(pulsedCards(container)).toHaveLength(0);
  unmount();
});
