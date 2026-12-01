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
