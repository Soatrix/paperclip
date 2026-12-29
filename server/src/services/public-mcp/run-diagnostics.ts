import { z } from "zod";
import { McpApiError, company, object, pathId, rows, type ApiDispatch, type Capability } from "./contracts.js";

const limit = z.number().int().min(1).max(50).default(20);
const cursor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 100).default(0);
const statuses = ["queued", "running", "succeeded", "failed", "cancelled", "timed_out", "scheduled_retry"] as const;
const errors = ["model_not_found", "provider_limit_wait", "provider_rate_limited", "adapter_failed", "provider_auth", "provider_rate_limit", "rate_limit", "rate_limited", "transient_upstream",
  "claude_output_idle", "adapter_timeout", "timeout", "configuration_error", "authentication_error",
  "provider_error", "provider_quota_exhausted", "process_lost", "cancelled"];
const kinds = ["item.started", "item.completed", "verification.recorded", "tool.execution.started",
  "tool.execution.progressed", "tool.execution.completed", "tool_gateway.discovery", "log", "status",
  "run.started", "run.finished", "run.failed", "adapter.invoke", "adapter.result", "error", "heartbeat"];
const safeNumber = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
const date = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
const id = (v: unknown) => z.uuid().safeParse(v).data ?? null;

/** Resolve the model alias from an agent's configuration.
 * The model alias lives on the agent (`adapter_config.model`), never on a
 * heartbeat run, so each run needs one agent-config lookup. Fail-closed: an
 * agent the connected principal cannot read yields no model rather than
 * failing the whole diagnostic page. `model` is not a secret and is safe to
 * expose across the public read-only boundary.
 */
async function agentModelAlias(p: Parameters<ApiDispatch>[0], api: ApiDispatch, agentId: string | null): Promise<string | null> {
  if (!agentId) return null;
  try {
    const config = await api(p, "GET", "/agents/" + pathId(agentId) + "/configuration");
    const adapterConfig = object(object(config).adapterConfig);
    const model = adapterConfig.model;
    return typeof model === "string" ? model : null;
  } catch {
    return null;
  }
}

function summary(value: unknown, companyId: string, model: string | null = null) {
  const r = object(value);
  if (r.companyId !== companyId || !id(r.id) || r.redacted) throw new McpApiError(404);
  const usage = object(r.usageJson);
  const startedAt = date(r.startedAt);
  const finishedAt = date(r.finishedAt);
  const elapsed = startedAt && finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : null;
  return {
    id: id(r.id), taskId: id(r.issueId), agentId: id(r.agentId), model,
    status: z.enum(statuses).safeParse(r.status).data ?? "other",
    createdAt: date(r.createdAt), startedAt, finishedAt, durationMs: safeNumber(r.durationMs) ?? safeNumber(elapsed),
    exitCode: safeNumber(r.exitCode),
    adapterType: ["claude_local", "codex_local", "native", "process", "http"].find(t => t === r.adapterType) ?? null,
    errorCode: r.errorCode == null ? null : errors.find(code => code === r.errorCode) ?? "other",
    scheduledRetryAt: date(r.scheduledRetryAt), scheduledRetryAttempt: safeNumber(r.scheduledRetryAttempt),
    retryOfRunId: id(r.retryOfRunId),
    inputTokens: safeNumber(usage.inputTokens ?? usage.input_tokens ?? r.inputTokens),
    outputTokens: safeNumber(usage.outputTokens ?? usage.output_tokens ?? r.outputTokens),
    cachedInputTokens: safeNumber(usage.cachedInputTokens ?? r.cachedInputTokens),
  };
}

export const runDiagnostics: Capability[] = [
  {
    name: "paperclip_list_runs",
    description: "List heartbeat runs and retry, duration and token metadata. Task, status and since filters apply within each agent or company page. Follow nextOffset even on empty filtered pages until null.",
    schema: z.object({ ...company, agentId: z.uuid().optional(), taskId: z.uuid().optional(),
      status: z.enum(statuses).optional(), since: z.iso.datetime().optional(), offset: cursor, limit }).strict(),
    run: async (p, a, api) => {
      const companyId = p.grant.companyId;
      if (a.taskId) {
        const issue = object(await api(p, "GET", "/issues/" + pathId(a.taskId)));
        if (issue.companyId !== companyId || issue.id !== a.taskId) throw new McpApiError(404);
      }
      const query = new URLSearchParams({ summary: "true", limit: String(a.limit), offset: String(a.offset) });
      if (a.agentId) query.set("agentId", String(a.agentId));
      const page = rows(await api(p, "GET", "/companies/" + pathId(companyId) + "/heartbeat-runs?" + query));
      let runs = page.filter(row => !object(row).redacted).map(row => summary(row, companyId))
        .filter(r => (!a.taskId || r.taskId === a.taskId) && (!a.agentId || r.agentId === a.agentId)
          && (!a.status || r.status === a.status)
          && (!a.since || (r.createdAt && Date.parse(r.createdAt) >= Date.parse(String(a.since)))));
      // Resolve the model alias per surviving run. One agent-config lookup per
      // run (N+1), fail-closed across the authorization boundary.
      runs = await Promise.all(runs.map(async (r) => ({ ...r, model: await agentModelAlias(p, api, r.agentId) })));
      return { runs, nextOffset: page.length === a.limit ? Number(a.offset) + page.length : null };
    },
  },
  {
    name: "paperclip_read_run",
    description: "Read a heartbeat run and a bounded page of sanitized event types, sequence numbers and timestamps. Use nextAfterSeq for the next page. Unknown types are grouped as other. No free text or payloads.",
    schema: z.object({ ...company, runId: z.uuid(), afterSeq: cursor, limit }).strict(),
    run: async (p, a, api) => {
      const base = "/heartbeat-runs/" + pathId(a.runId);
      const run = summary(await api(p, "GET", base), p.grant.companyId);
      if (run.id !== a.runId) throw new McpApiError(404);
      const model = await agentModelAlias(p, api, run.agentId);
      const query = new URLSearchParams({ afterSeq: String(a.afterSeq), limit: String(a.limit) });
      const page = rows(await api(p, "GET", base + "/events?" + query));
      const events = page.map(value => {
        const e = object(value);
        if (e.runId !== run.id || e.companyId !== p.grant.companyId || safeNumber(e.seq) === null) {
          throw new McpApiError(404);
        }
        return { seq: safeNumber(e.seq), createdAt: date(e.createdAt),
          eventType: kinds.find(kind => kind === e.eventType) ?? "other" };
      });
      return { run: { ...run, model }, events, nextAfterSeq: events.length === a.limit ? events.at(-1)?.seq ?? null : null };
    },
  },
];
