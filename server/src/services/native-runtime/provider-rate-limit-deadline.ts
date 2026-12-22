/** An elapsed gateway reset is not a reason to abandon recovery. Allow a
 * bounded pause before retrying rather than immediately hammering the provider. */
export const ELAPSED_RATE_LIMIT_BACKOFF_MS = 60_000;

export function resolveRateLimitDeadline(reported: Date | null, observedAt: Date, defaultCooldownMs: number) {
  const observed = observedAt.getTime();
  const reset = reported?.getTime();
  if (reset !== undefined && Number.isFinite(reset) && reset > observed) {
    return { resetAt: new Date(reset), estimated: false };
  }
  const elapsed = reset !== undefined && Number.isFinite(reset);
  return { resetAt: new Date(observed + (elapsed ? ELAPSED_RATE_LIMIT_BACKOFF_MS : defaultCooldownMs)), estimated: true };
}

/**
 * A per-minute request or token window, as a gateway (LiteLLM, OpenRouter, a
 * provider's own RPM/TPM cap) words it. Such a limit clears within a minute, so
 * holding work for the hour-long unreported-reset default parks the agent for
 * no reason.
 */
const PER_MINUTE_RATE_LIMIT_RE =
  /(?:per[\s_-]?min(?:ute)?\b|\/\s?min(?:ute)?\b|\b(?:rpm|tpm)\b|(?:requests?|tokens?)[\s_-]+per[\s_-]+minute|\bminute[\s_-]+(?:rate[\s_-]+)?limit)/i;

export function isPerMinuteRateLimitMessage(message: string | null | undefined): boolean {
  return typeof message === "string" && PER_MINUTE_RATE_LIMIT_RE.test(message);
}

/**
 * LiteLLM surfaces NVIDIA NIM failures as `BadRequestError` / `RateLimitError`
 * wrapping `Nvidia_nimException`. A NIM rate limit is a per-minute gateway
 * window, so it is transient: back off briefly and retry rather than failing
 * the run or parking it for the default hour-long cooldown.
 */
export function isNvidiaNimError(message: string | null | undefined): boolean {
  if (typeof message !== "string") return false;
  const lower = message.toLowerCase();
  return lower.includes("nvidia_nim") && (
    lower.includes("degraded") ||
    /(?:too many requests|rate limit|429)/.test(lower)
  );
}

/**
 * A NIM function the provider itself marks DEGRADED ("DEGRADED function cannot
 * be invoked") is a provider-side health outage, not a per-minute window: it
 * has stayed failed across days while every re-invocation returns the same 400.
 * Retrying it on the per-minute cadence does not catch a recovery — it only
 * multiplies the failures — so such a refusal waits the default outage-scale
 * cooldown instead.
 */
export function isNvidiaNimDegradedError(message: string | null | undefined): boolean {
  if (typeof message !== "string") return false;
  const lower = message.toLowerCase();
  return lower.includes("nvidia_nim") && lower.includes("degraded");
}

/**
 * The gateway's router cools down a deployment that fails and, once every
 * deployment for the model group is cooling down, refuses further requests:
 * "No deployments available for selected model, Try again in 150 seconds. All
 * deployments for selected model are in cooldown." The refusal states the wait
 * until the soonest cooldown expires, so the hold honors it instead of parking
 * the agent for the outage-scale default. Mirrors the adapter-side handling in
 * the claude_local adapter's parse.ts.
 */
const ROUTER_COOLDOWN_RE =
  /(?:no deployments available for selected model|all deployments (?:for|of) (?:the )?(?:selected|requested) model (?:are|is) (?:currently )?in cooldown)/i;
const ROUTER_COOLDOWN_RETRY_WINDOW_RE = /try again in\s+(\d+)\s*seconds?/i;
/** The router's own default deployment cooldown, used when the refusal names no window. */
const ROUTER_COOLDOWN_DEFAULT_WINDOW_MS = 60_000;
/** The pad added to a stated window, so a retry does not race its expiry. */
const ROUTER_COOLDOWN_RETRY_BUFFER_MS = 10_000;

export function isRouterCooldownNoDeploymentsError(message: string | null | undefined): boolean {
  return typeof message === "string" && ROUTER_COOLDOWN_RE.test(message);
}

/** The wait the router-cooldown refusal states, plus the retry pad; null for any other message. */
export function routerCooldownRetryWindowMs(message: string | null | undefined): number | null {
  if (!isRouterCooldownNoDeploymentsError(message)) return null;
  const seconds = (message ?? "").match(ROUTER_COOLDOWN_RETRY_WINDOW_RE)?.[1];
  const parsed = seconds !== undefined ? Number.parseInt(seconds, 10) : Number.NaN;
  const windowMs = Number.isInteger(parsed) && parsed > 0 ? parsed * 1000 : ROUTER_COOLDOWN_DEFAULT_WINDOW_MS;
  return windowMs + ROUTER_COOLDOWN_RETRY_BUFFER_MS;
}

/** The cooldown to assume for a rate limit that reported no reset time. */
export function rateLimitDefaultCooldownMs(message: string | null | undefined, defaultCooldownMs: number): number {
  if (isNvidiaNimDegradedError(message)) return defaultCooldownMs;
  // A router-cooldown refusal states its own (short) wait.
  const routerWindow = routerCooldownRetryWindowMs(message);
  if (routerWindow !== null) return Math.min(routerWindow, defaultCooldownMs);
  return (isPerMinuteRateLimitMessage(message) || isNvidiaNimError(message))
    ? Math.min(defaultCooldownMs, ELAPSED_RATE_LIMIT_BACKOFF_MS)
    : defaultCooldownMs;
}
