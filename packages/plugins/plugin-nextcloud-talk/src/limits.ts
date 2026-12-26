/**
 * Keeps agents that mention each other in Talk from going on without end.
 *
 * An agent's instructions cannot guarantee that, so the plugin counts for itself. The counts are in
 * memory, so a restart of Paperclip clears them.
 */

/** How often one mention can lead to the next: two agents get two messages each. */
export const MAX_TURNS = 4;
/** How often two agents can wake each other in an hour, in both directions and all rooms together. */
export const MAX_PAIR_WAKES = 6;
export const DEFAULT_WAKES_PER_HOUR = 20;

const HOUR = 60 * 60_000;
/** A message that an agent sends this soon after its Talk run still counts as part of that run. */
const TURN_LINGERS = 10 * 60_000;
/** A follow-up task counts as part of the run that it continues, but not for longer than this. */
const LONGEST_RUN = 24 * HOUR;

export interface TalkRun {
  account: string;
  /** 0 when a person asked, otherwise the number of agent mentions that led to this run. */
  turn: number;
  startedAt: number;
  endedAt?: number;
}

export type Refusal = "turns" | "pair" | "total";

export function createAgentLimits(now: () => number = Date.now) {
  let runs: TalkRun[] = [];
  let wakes: number[] = [];
  const pairs = new Map<string, number[]>();
  const notices = new Map<string, number>();
  const recent = (times: number[] = []) => times.filter(time => now() - time < HOUR);

  return {
    /** Call this when the run is planned, and `end` when it and its follow-up task are over. */
    begin(account: string, turn: number): TalkRun {
      // A person has joined in, so what the agent did before no longer counts.
      if (turn === 0) runs = runs.filter(old => old.account !== account);
      const run: TalkRun = { account, turn, startedAt: now() };
      runs.push(run);
      return run;
    },

    end(run: TalkRun): void {
      run.endedAt = now();
    },

    /**
     * The turn that a mention by this agent takes. It depends on the agent's own runs and not on
     * what the message replies to, so an agent cannot start again at 1 with a new message or room.
     */
    turnOf(sender: string): number {
      runs = runs.filter(run =>
        run.endedAt === undefined ? now() - run.startedAt < LONGEST_RUN : now() - run.endedAt < TURN_LINGERS);
      return Math.max(0, ...runs.filter(run => run.account === sender).map(run => run.turn)) + 1;
    },

    /** Counts a mention, and says why it must not wake the agent, or returns null if it may. */
    refuse(sender: string, account: string, turn: number, wakesPerHour: number): Refusal | null {
      const pair = [sender, account].sort().join("\n");
      const before = recent(pairs.get(pair));
      // Refused mentions count here too, so two agents that keep trying stay stopped.
      pairs.set(pair, [...before, now()].slice(-MAX_PAIR_WAKES));
      wakes = recent(wakes);
      if (turn > MAX_TURNS) return "turns";
      if (before.length >= MAX_PAIR_WAKES) return "pair";
      if (wakes.length >= wakesPerHour) return "total";
      wakes.push(now());
      return null;
    },

    /** True at most once an hour for each key, so that the notices do not fill the room. */
    shouldNotify(key: string): boolean {
      for (const [old, time] of notices) if (now() - time >= HOUR) notices.delete(old);
      if (notices.has(key)) return false;
      notices.set(key, now());
      return true;
    },
  };
}
