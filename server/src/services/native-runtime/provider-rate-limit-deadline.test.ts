import { describe, expect, it } from "vitest";
import {
  ELAPSED_RATE_LIMIT_BACKOFF_MS,
  isNvidiaNimDegradedError,
  isNvidiaNimError,
  isPerMinuteRateLimitMessage,
  isRouterCooldownNoDeploymentsError,
  rateLimitDefaultCooldownMs,
  resolveRateLimitDeadline,
  routerCooldownRetryWindowMs,
} from "./provider-rate-limit-deadline.js";

const HOUR = 60 * 60_000;

describe("per-minute rate limits", () => {
  it.each([
    "LiteLLM Rate Limit Handler for rate limit type = key. Crossed TPM / RPM / Max Parallel Request Limit. current rpm: 35, rpm limit: 35",
    "Rate limit exceeded: free-models-per-min.",
    "429 Too Many Requests: limit 40 requests per minute",
    "Rate limit reached for tokens per minute (TPM)",
    "Quota exceeded: 40 req/min",
  ])("recognizes %s", (message) => {
    expect(isPerMinuteRateLimitMessage(message)).toBe(true);
    expect(rateLimitDefaultCooldownMs(message, HOUR)).toBe(ELAPSED_RATE_LIMIT_BACKOFF_MS);
  });

  it.each([
    "Rate limit exceeded: free-models-per-day.",
    "You've hit your limit",
    "429 Too Many Requests",
    "",
    null,
  ])("keeps the default cooldown for %s", (message) => {
    expect(isPerMinuteRateLimitMessage(message)).toBe(false);
    expect(rateLimitDefaultCooldownMs(message, HOUR)).toBe(HOUR);
  });

  it("never lengthens a shorter default", () => {
    expect(rateLimitDefaultCooldownMs("rpm limit: 35", 10_000)).toBe(10_000);
  });

  it("holds a per-minute 429 with no reported reset for about a minute", () => {
    const observedAt = new Date("2026-12-18T12:00:00.000Z");
    const deadline = resolveRateLimitDeadline(null, observedAt, rateLimitDefaultCooldownMs("current rpm: 35, rpm limit: 35", HOUR));
    expect(deadline.resetAt.toISOString()).toBe("2026-12-18T12:01:00.000Z");
    expect(deadline.estimated).toBe(true);
  });
});

describe("NVIDIA NIM errors via LiteLLM", () => {
  it("applies the bounded cooldown to a NIM 429 rate limit", () => {
    const message = "litellm.RateLimitError: Nvidia_nimException - Error code: 429 - {'status': 429, 'title': 'Too Many Requests'}";
    expect(isNvidiaNimError(message)).toBe(true);
    expect(isNvidiaNimDegradedError(message)).toBe(false);
    expect(rateLimitDefaultCooldownMs(message, HOUR)).toBe(ELAPSED_RATE_LIMIT_BACKOFF_MS);
  });

  // A DEGRADED NIM function stayed failed for days while every per-minute
  // re-invocation returned the same 400, so the refusal waits the default
  // outage cooldown instead of the per-minute backoff.
  it("keeps the default outage cooldown for a DEGRADED NIM function refusal", () => {
    const message = "litellm.BadRequestError: Nvidia_nimException - Error code: 400 - {'status': 400, 'title': 'Bad Request', 'detail': \"Function id '948fe171-ce7a-4332-8bc0-5e14e90259f9': DEGRADED function cannot be invoked\"}";
    expect(isNvidiaNimDegradedError(message)).toBe(true);
    expect(isNvidiaNimError(message)).toBe(true);
    expect(rateLimitDefaultCooldownMs(message, HOUR)).toBe(HOUR);
    const observedAt = new Date("2026-12-21T06:00:00.000Z");
    const deadline = resolveRateLimitDeadline(null, observedAt, rateLimitDefaultCooldownMs(message, HOUR));
    expect(deadline.resetAt.toISOString()).toBe("2026-12-21T07:00:00.000Z");
    expect(deadline.estimated).toBe(true);
  });

  it("still lengthens nothing when the default is shorter than the outage cooldown", () => {
    const message = "Nvidia_nimException - DEGRADED function cannot be invoked";
    expect(rateLimitDefaultCooldownMs(message, 10_000)).toBe(10_000);
  });

  it("does not treat unrelated errors as NVIDIA NIM", () => {
    expect(isNvidiaNimError("429 Too Many Requests")).toBe(false);
    expect(isNvidiaNimError("some other provider error")).toBe(false);
    expect(isNvidiaNimError(null)).toBe(false);
    expect(isNvidiaNimDegradedError("429 Too Many Requests")).toBe(false);
    expect(isNvidiaNimDegradedError(null)).toBe(false);
    expect(rateLimitDefaultCooldownMs("429 Too Many Requests", HOUR)).toBe(HOUR);
  });
});

describe("LiteLLM router cooldown refusals", () => {
  const ROUTER_COOLDOWN =
    "litellm.RouterRateLimitError: No deployments available for selected model, Try again in 150 seconds. All deployments for selected model are in cooldown. Passed model=soatrix-reasoning. pre-call-checks=False, cooldown_list=['906e7a03-be43-4fbb-8aac-3211bfe4b9ef', '32d81b5b-8735-4ea2-be7b-053e2a719dc1']";

  // The refusal states the wait until the soonest deployment cooldown expires;
  // holding the agent for the outage-scale default would park it far past the
  // router's own recovery.
  it("waits the stated window instead of the outage-scale default", () => {
    expect(isRouterCooldownNoDeploymentsError(ROUTER_COOLDOWN)).toBe(true);
    expect(routerCooldownRetryWindowMs(ROUTER_COOLDOWN)).toBe(160_000);
    expect(rateLimitDefaultCooldownMs(ROUTER_COOLDOWN, HOUR)).toBe(160_000);
    const observedAt = new Date("2026-12-22T08:00:00.000Z");
    const deadline = resolveRateLimitDeadline(null, observedAt, rateLimitDefaultCooldownMs(ROUTER_COOLDOWN, HOUR));
    expect(deadline.resetAt.toISOString()).toBe("2026-12-22T08:02:40.000Z");
    expect(deadline.estimated).toBe(true);
  });

  it("uses the router's default cooldown when the refusal names no window", () => {
    const unstated =
      "litellm.RouterRateLimitError: No deployments available for selected model. Passed model=soatrix-reasoning. pre-call-checks=False, cooldown_list=[]";
    expect(routerCooldownRetryWindowMs(unstated)).toBe(70_000);
    expect(rateLimitDefaultCooldownMs(unstated, HOUR)).toBe(70_000);
  });

  it("never lengthens a shorter default", () => {
    expect(rateLimitDefaultCooldownMs(ROUTER_COOLDOWN, 10_000)).toBe(10_000);
  });

  it("does not treat other rate-limit refusals as router cooldowns", () => {
    expect(isRouterCooldownNoDeploymentsError("429 Too Many Requests")).toBe(false);
    expect(isRouterCooldownNoDeploymentsError("litellm.RateLimitError: Nvidia_nimException - Error code: 429")).toBe(false);
    expect(isRouterCooldownNoDeploymentsError(null)).toBe(false);
    expect(routerCooldownRetryWindowMs("429 Too Many Requests")).toBeNull();
  });
});
