/** Shared provider-turn inactivity clock for the direct driver and native sidecar. */
export const ACPX_TURN_STALL_TIMEOUT_MS = 15 * 60_000;
export const ACPX_TURN_START_TIMEOUT_MS = 30 * 60_000;
export const TURN_STALL_TIMEOUT_ENV = "PAPERCLIP_ACPX_TURN_STALL_TIMEOUT_MS";
export const TURN_START_TIMEOUT_ENV = "PAPERCLIP_ACPX_TURN_START_TIMEOUT_MS";

export class AcpxTurnStalledError extends Error {
  readonly code = "acpx_turn_stalled";

  constructor(boundMs: number, phase: "start" | "stream") {
    const seconds = Math.max(1, Math.round(boundMs / 1_000));
    super(
      phase === "start"
        ? `ACPX turn was not accepted by the provider within ${seconds}s; treating the provider generation as stalled`
        : `ACPX turn produced no stream events for ${seconds}s; treating the provider generation as stalled`,
    );
    this.name = "AcpxTurnStalledError";
  }
}

/**
 * Re-arming idle clock for one provider turn. Every observed stream event (or
 * the provider's prompt acknowledgement) feeds the clock. A turn the provider
 * has not accepted yet uses the wider start bound so legitimate queueing is
 * not mistaken for a stall. Expiry while a runtime answer is durably pending
 * simply re-arms: that turn is input-blocked, not stalled.
 */
export class AcpxTurnStallWatchdog {
  readonly #streamTimeoutMs: number;
  readonly #startTimeoutMs: number;
  readonly #shouldDefer: () => boolean;
  #started = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #armedWallMs = 0;
  #armedMonotonicMs = 0;
  #armedBoundMs = 0;
  #failure: AcpxTurnStalledError | undefined;
  #disposed = false;
  readonly #waiters = new Set<(error: Error) => void>();

  constructor(
    streamTimeoutMs: number,
    startTimeoutMs: number,
    shouldDefer: () => boolean,
  ) {
    this.#streamTimeoutMs = positiveTimeoutMs(streamTimeoutMs);
    this.#startTimeoutMs = Math.max(this.#streamTimeoutMs, positiveTimeoutMs(startTimeoutMs));
    this.#shouldDefer = shouldDefer;
    this.#arm();
  }

  markStarted(): void {
    if (this.#started) return;
    this.#started = true;
    if (this.#timer !== null) this.#arm();
  }

  feed(): void {
    // The first event is also acceptance; arm the stream clock only once.
    this.#started = true;
    this.#arm();
  }

  race<T>(pending: Promise<T>): Promise<T> {
    if (this.#failure) {
      // Observe even a late rejected operation without losing the stall reason.
      void pending.catch(() => undefined);
      return Promise.reject(this.#failure);
    }
    if (this.#disposed) return pending;
    // Do not attach another reaction to one never-settled stall promise for
    // every streamed token. Retain only currently outstanding waits.
    return new Promise<T>((resolve, reject) => {
      this.#waiters.add(reject);
      void pending.then(
        value => { this.#waiters.delete(reject); resolve(value); },
        error => { this.#waiters.delete(reject); reject(error); },
      );
    });
  }

  dispose(): void {
    this.#disposed = true;
    this.#clearTimer();
    this.#waiters.clear();
  }

  #bound(): number {
    return this.#started ? this.#streamTimeoutMs : this.#startTimeoutMs;
  }

  #arm(): void {
    if (this.#disposed || this.#failure) return;
    this.#clearTimer();
    const bound = this.#bound();
    this.#armedBoundMs = bound;
    this.#armedWallMs = Date.now();
    this.#armedMonotonicMs = performance.now();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (this.#shouldDefer()) {
        this.#arm();
        return;
      }
      // A suspended host or event-loop pause can deliver this callback after a
      // long wall-clock gap while barely advancing the monotonic clock. Re-arm
      // instead of declaring a provider stall for local inactivity.
      const wallElapsed = Date.now() - this.#armedWallMs;
      const monotonicElapsed = performance.now() - this.#armedMonotonicMs;
      if (
        wallElapsed > this.#armedBoundMs + 30_000 &&
        monotonicElapsed < this.#armedBoundMs
      ) {
        this.#arm();
        return;
      }
      const error = new AcpxTurnStalledError(this.#armedBoundMs, this.#started ? "stream" : "start");
      this.#failure = error;
      for (const reject of this.#waiters) reject(error);
      this.#waiters.clear();
    }, bound);
    this.#timer.unref?.();
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}

export function positiveTimeoutMs(value: number): number {
  // Node converts out-of-range timer delays to 1 ms. Clamp instead of
  // accidentally cancelling a healthy turn when an operator sets a long bound.
  return Number.isFinite(value) && value > 0
    ? Math.max(1, Math.min(2_147_483_647, Math.floor(value))) : 1;
}

export function environmentTimeoutMs(
  environment: NodeJS.ProcessEnv,
  key: string,
): number | undefined {
  const raw = environment[key]?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? positiveTimeoutMs(parsed) : undefined;
}

