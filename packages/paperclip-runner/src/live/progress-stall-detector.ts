/**
 * Progress-aware stall detection and safe recovery for Paperclip runners.
 *
 * Owns runner progress detection after #137. A runner is considered stalled
 * only when it has made no *durable* progress within the progress deadline:
 * durable progress is a completed tool call, model-stream output, or any
 * other work that persisted a result. Tool *discovery* events alone never
 * reset the progress deadline, so a runner that keeps re-discovering tools
 * without dispatching or completing work still stalls.
 *
 * Legitimate bounds are respected: an active subprocess (tool in flight) and
 * a provider wait still within its bounded window hold the deadline open.
 * When the deadline is exceeded the detector reports a stall decision with a
 * reason and the last progress timestamp, then a bounded backoff schedule
 * drives actionable escalation instead of blind retry/replay.
 */
export type ProgressStallCode =
  | "runner_stalled_no_durable_progress"
  | "runner_stalled_provider_wait_exceeded"
  | "runner_stalled_discovery_outpaces_completion"
  | "runner_stalled_active_subprocess_hung"
  | "runner_recovered";

export interface ProgressStallDecision {
  readonly stalled: boolean;
  readonly code: ProgressStallCode;
  /** Human-actionable reason, persisted with the run. */
  readonly reason: string;
  /** Milliseconds since the last durable progress (or since start if none). */
  readonly silentMs: number;
  readonly lastProgressAt: number;
  readonly pendingTools: number;
  readonly dispatchedCalls: number;
  readonly completedCalls: number;
  readonly discoveryEvents: number;
  /** Next backoff delay in ms when stalled, or null when not stalled/recovered. */
  readonly nextBackoffMs: number | null;
}

export interface ProgressStallDetectorOptions {
  /** How long a runner may go without durable progress before stalling. */
  deadlineMs: number;
  /** Max legitimate provider wait; waits beyond this are a stall, not bounded. */
  boundedProviderWaitMs: number;
  /** Backoff steps in ms applied on each consecutive stall evaluation. */
  backoffStepsMs?: readonly number[];
  /** Maximum backoff delay in ms. */
  maxBackoffMs?: number;
  now?: () => number;
  /** While true the detector defers (human permission/elicitation holds the turn). */
  isWaitingForUser?: () => boolean;
  onStall?: (decision: ProgressStallDecision) => void;
}

const DEFAULT_BACKOFF_STEPS_MS = [2_000, 5_000, 10_000, 20_000] as const;

/** Fenced side-effect record: why the run stalled and when it last progressed. */
export interface ProgressStallPersistedState {
  readonly code: ProgressStallCode;
  readonly reason: string;
  readonly lastProgressAt: number;
  readonly silentMs: number;
  readonly pendingTools: number;
  readonly dispatchedCalls: number;
  readonly completedCalls: number;
  readonly discoveryEvents: number;
}

export class ProgressStallDetector {
  readonly deadlineMs: number;
  readonly boundedProviderWaitMs: number;
  readonly backoff: readonly number[];
  readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly isWaitingForUser: () => boolean;
  private readonly onStall?: (decision: ProgressStallDecision) => void;

  private #startedAt: number;
  private #lastProgressAt: number;
  private #discoveryEvents = 0;
  private #dispatchedCalls = 0;
  private #completedCalls = 0;
  private #pendingTools = 0;
  private #providerWaitStartedAt: number | null = null;
  private #backoffIndex = 0;
  private #tripped = false;
  private #recovered = false;
  private #disposed = false;

  constructor(options: ProgressStallDetectorOptions) {
    const deadlineMs = Number(options.deadlineMs);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      throw new Error("ProgressStallDetector: deadlineMs must be a positive finite number");
    }
    const boundedProviderWaitMs = Number(options.boundedProviderWaitMs);
    if (!Number.isFinite(boundedProviderWaitMs) || boundedProviderWaitMs <= 0) {
      throw new Error("ProgressStallDetector: boundedProviderWaitMs must be a positive finite number");
    }
    this.deadlineMs = deadlineMs;
    this.boundedProviderWaitMs = boundedProviderWaitMs;
    this.backoff = options.backoffStepsMs && options.backoffStepsMs.length > 0
      ? [...options.backoffStepsMs]
      : [...DEFAULT_BACKOFF_STEPS_MS];
    this.maxBackoffMs = options.maxBackoffMs !== undefined
      ? Math.max(1, Math.floor(options.maxBackoffMs))
      : this.backoff[this.backoff.length - 1];
    this.now = options.now ?? (() => Date.now());
    this.isWaitingForUser = options.isWaitingForUser ?? (() => false);
    this.onStall = options.onStall;
    const startedAt = this.now();
    this.#startedAt = startedAt;
    this.#lastProgressAt = startedAt;
  }

  get startedAt(): number { return this.#startedAt; }
  get lastProgressAt(): number { return this.#lastProgressAt; }
  get pendingTools(): number { return this.#pendingTools; }
  get dispatchedCalls(): number { return this.#dispatchedCalls; }
  get completedCalls(): number { return this.#completedCalls; }
  get discoveryEvents(): number { return this.#discoveryEvents; }
  get tripped(): boolean { return this.#tripped; }
  get recovered(): boolean { return this.#recovered; }
  get disposed(): boolean { return this.#disposed; }

  /** A tool was discovered (server-side). Discovery alone never resets the deadline. */
  recordDiscovery(): void {
    if (this.#disposed || this.#tripped) return;
    this.#discoveryEvents += 1;
  }

  /** A tool call was dispatched to the runner. Holds the deadline open while in flight. */
  recordDispatchedCall(): void {
    if (this.#disposed) return;
    this.#dispatchedCalls += 1;
    this.#pendingTools += 1;
  }

  /** A tool call completed with a result — durable progress. Resets the deadline and clears a prior stall. */
  recordCompletedCall(): void {
    if (this.#disposed) return;
    this.#completedCalls += 1;
    if (this.#pendingTools > 0) this.#pendingTools -= 1;
    this.#lastProgressAt = this.now();
    this.#tripped = false;
    this.#recovered = true;
    this.#backoffIndex = 0;
  }

  /** Model-stream output was received — durable progress. Resets the deadline and clears a prior stall. */
  recordStreamOutput(): void {
    if (this.#disposed) return;
    this.#lastProgressAt = this.now();
    this.#tripped = false;
    this.#recovered = true;
    this.#backoffIndex = 0;
  }

  /** A provider wait began (gateway queue / provider acceptance). */
  recordProviderWaitStart(): void {
    if (this.#disposed) return;
    this.#providerWaitStartedAt = this.now();
  }

  /** The provider wait ended (turn accepted / work started). */
  recordProviderWaitEnd(): void {
    if (this.#disposed) return;
    this.#providerWaitStartedAt = null;
  }

  /** A subprocess/tool is no longer active (abandoned without a completed result). */
  noteToolIdle(): void {
    if (this.#disposed) return;
    if (this.#pendingTools > 0) this.#pendingTools -= 1;
  }

  dispose(): void {
    this.#disposed = true;
  }

  /** Evaluate the stall condition now, returning a decision. Persists reason + last progress. */
  evaluate(now?: number): ProgressStallDecision {
    if (this.#disposed) {
      return this.#decision(false, "runner_recovered", "Detector disposed.", 0);
    }
    const at = now ?? this.now();
    const silentMs = Math.max(0, at - this.#lastProgressAt);
    const providerWaitMs = this.#providerWaitStartedAt !== null
      ? Math.max(0, at - this.#providerWaitStartedAt)
      : 0;

    // Human permission/elicitation legitimately holds the turn; defer without
    // resetting so resolving the prompt does not immediately trip.
    if (this.isWaitingForUser()) {
      return this.#decision(false, "runner_recovered", "Waiting for user input; progress deadline deferred.", silentMs);
    }

    // Active subprocess: a tool in flight is legitimate work, not a stall.
    if (this.#pendingTools > 0) {
      return this.#decision(false, "runner_recovered", `${this.#pendingTools} tool call(s) in flight; deadline held open by active subprocess.`, silentMs);
    }

    // Provider wait still within its bounded window is legitimate; beyond it is a stall.
    if (providerWaitMs > 0 && providerWaitMs <= this.boundedProviderWaitMs) {
      return this.#decision(false, "runner_recovered", `Provider wait within bounded window (${Math.round(providerWaitMs / 1000)}s); not a stall.`, silentMs);
    }
    if (providerWaitMs > this.boundedProviderWaitMs && !this.#tripped) {
      return this.#trip(at, "runner_stalled_provider_wait_exceeded",
        `Provider wait exceeded bounded window (${Math.round(providerWaitMs / 1000)}s > ${Math.round(this.boundedProviderWaitMs / 1000)}s) with no durable progress.`,
        silentMs);
    }

    // Repeated discovery alone does not reset the deadline: if discovery keeps
    // outpacing completion with no completed call, the runner is not progressing.
    if (this.#discoveryEvents > 0 && this.#completedCalls === 0 && silentMs >= this.deadlineMs && !this.#tripped) {
      return this.#trip(at, "runner_stalled_discovery_outpaces_completion",
        `${this.#discoveryEvents} discovery event(s) recorded but ${this.#completedCalls} call(s) completed; no durable progress for ${Math.round(silentMs / 1000)}s.`,
        silentMs);
    }

    // No durable progress within the progress deadline: stall.
    if (silentMs >= this.deadlineMs && !this.#tripped) {
      return this.#trip(at, "runner_stalled_no_durable_progress",
        `No durable progress (completed call or model-stream output) for ${Math.round(silentMs / 1000)}s; progress deadline ${this.deadlineMs}ms exceeded.`,
        silentMs);
    }

    if (this.#tripped && !this.#recovered) {
      // Already tripped, awaiting recovery; keep reporting the stall and
      // advance the bounded backoff toward actionable escalation.
      const nextBackoffMs = this.#nextBackoff();
      this.#advanceBackoff();
      return this.#decision(true, this.#lastCode, this.#lastReason, silentMs, nextBackoffMs);
    }

    return this.#decision(false, "runner_recovered", "Making durable progress; no stall.", silentMs);
  }

  /** Mark the runner recovered after a stall (one wake produced progress). Clears the trip. */
  markRecovered(): void {
    this.#tripped = false;
    this.#recovered = true;
    this.#backoffIndex = 0;
    this.#lastProgressAt = this.now();
  }

  /** Persisted state for the run record (reason + last progress). */
  persistedState(): ProgressStallPersistedState {
    return {
      code: this.#tripped ? this.#lastCode : "runner_recovered",
      reason: this.#lastReason,
      lastProgressAt: this.#lastProgressAt,
      silentMs: Math.max(0, this.now() - this.#lastProgressAt),
      pendingTools: this.#pendingTools,
      dispatchedCalls: this.#dispatchedCalls,
      completedCalls: this.#completedCalls,
      discoveryEvents: this.#discoveryEvents,
    };
  }

  private #lastCode: ProgressStallCode = "runner_recovered";
  private #lastReason = "";

  private #nextBackoff(): number | null {
    if (this.backoff.length === 0) return null;
    const step = this.backoff[Math.min(this.#backoffIndex, this.backoff.length - 1)];
    return Math.min(step, this.maxBackoffMs);
  }

  private #advanceBackoff(): void {
    if (this.#backoffIndex < this.backoff.length - 1) this.#backoffIndex += 1;
  }

  private #decision(
    stalled: boolean,
    code: ProgressStallCode,
    reason: string,
    silentMs: number,
    nextBackoffMs: number | null = null,
  ): ProgressStallDecision {
    return {
      stalled,
      code,
      reason,
      silentMs,
      lastProgressAt: this.#lastProgressAt,
      pendingTools: this.#pendingTools,
      dispatchedCalls: this.#dispatchedCalls,
      completedCalls: this.#completedCalls,
      discoveryEvents: this.#discoveryEvents,
      nextBackoffMs,
    };
  }

  private #trip(at: number, code: ProgressStallCode, reason: string, silentMs: number): ProgressStallDecision {
    this.#tripped = true;
    this.#recovered = false;
    this.#lastCode = code;
    this.#lastReason = reason;
    const nextBackoffMs = this.#nextBackoff();
    this.#advanceBackoff();
    const decision = this.#decision(true, code, reason, silentMs, nextBackoffMs);
    this.onStall?.(decision);
    return decision;
  }
}

export function createProgressStallDetector(options: ProgressStallDetectorOptions): ProgressStallDetector {
  return new ProgressStallDetector(options);
}
