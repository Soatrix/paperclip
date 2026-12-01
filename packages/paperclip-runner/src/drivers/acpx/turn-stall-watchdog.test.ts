import { afterEach, expect, it, vi } from "vitest";
import { AcpxTurnStallWatchdog, positiveTimeoutMs } from "./turn-stall-watchdog.js";

afterEach(() => vi.useRealTimers());

it("does not convert out-of-range configured timeouts to a 1 ms timer", () => {
  expect(positiveTimeoutMs(3_000_000_000)).toBe(2_147_483_647);
  expect(positiveTimeoutMs(0.1)).toBe(1);
});

it("defers the start and stream clocks while blocked and re-arms on activity", async () => {
  vi.useFakeTimers();
  let blocked = true;
  const stall = new AcpxTurnStallWatchdog(50, 100, () => blocked);
  try {
    await vi.advanceTimersByTimeAsync(200);
    blocked = false;
    stall.markStarted();
    for (let index = 0; index < 10; index++) {
      await expect(stall.race(Promise.resolve(index))).resolves.toBe(index);
      await vi.advanceTimersByTimeAsync(40);
      stall.feed();
    }
    const failure = expect(stall.race(new Promise<never>(() => undefined))).rejects.toThrow("no stream events");
    await vi.advanceTimersByTimeAsync(50);
    await failure;
  } finally {
    stall.dispose();
  }
});

it("does not re-arm after disposal or a late prompt acknowledgement", async () => {
  vi.useFakeTimers();
  const stall = new AcpxTurnStallWatchdog(50, 100, () => false);
  stall.dispose();
  stall.markStarted();
  stall.feed();
  expect(vi.getTimerCount()).toBe(0);
  await expect(stall.race(Promise.resolve("settled"))).resolves.toBe("settled");
});

it("preserves the start deadline and sticky failure after late activity", async () => {
  vi.useFakeTimers();
  const stall = new AcpxTurnStallWatchdog(50, 100, () => false);
  try {
    const failure = expect(stall.race(new Promise<never>(() => undefined))).rejects.toThrow("not accepted");
    await vi.advanceTimersByTimeAsync(99);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    stall.markStarted();
    stall.feed();
    expect(vi.getTimerCount()).toBe(0);
    await expect(stall.race(Promise.resolve("late"))).rejects.toThrow("not accepted");
  } finally {
    stall.dispose();
  }
});

it("rejects all outstanding waits with one stream stall and observes late provider rejection", async () => {
  vi.useFakeTimers();
  const stall = new AcpxTurnStallWatchdog(50, 100, () => false);
  let rejectProvider!: (error: Error) => void;
  const provider = new Promise<never>((_, reject) => { rejectProvider = reject; });
  try {
    stall.markStarted();
    const first = stall.race(provider).catch(error => error);
    const second = stall.race(new Promise<never>(() => undefined)).catch(error => error);
    await vi.advanceTimersByTimeAsync(50);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(a).toMatchObject({ code: "acpx_turn_stalled", message: expect.stringContaining("no stream events") });
    rejectProvider(new Error("late transport loss"));
    await Promise.resolve();
    await expect(stall.race(Promise.reject(new Error("late receipt failure")))).rejects.toBe(a);
  } finally {
    stall.dispose();
  }
});

it("arms exactly one stream deadline for the first provider event", () => {
  vi.useFakeTimers();
  const stall = new AcpxTurnStallWatchdog(50, 100, () => false);
  const timer = vi.spyOn(globalThis, "setTimeout");
  try {
    stall.feed();
    expect(timer).toHaveBeenCalledTimes(1);
    expect(timer).toHaveBeenLastCalledWith(expect.any(Function), 50);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    timer.mockRestore();
    stall.dispose();
  }
});

it("preserves a transport failure before the stall deadline without synthesizing a stall", async () => {
  vi.useFakeTimers();
  const stall = new AcpxTurnStallWatchdog(50, 100, () => false);
  const transport = new Error("synthetic provider disconnect");
  try {
    stall.markStarted();
    await vi.advanceTimersByTimeAsync(49);
    await expect(stall.race(Promise.reject(transport))).rejects.toBe(transport);
    stall.dispose();
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stall.dispose();
  }
});

it("preserves an outstanding provider receipt after watchdog disposal", async () => {
  vi.useFakeTimers();
  const stall = new AcpxTurnStallWatchdog(50, 100, () => false);
  let settle!: (receipt: { status: string; usage: { inputTokens: number } }) => void;
  const provider = new Promise<{ status: string; usage: { inputTokens: number } }>(resolve => { settle = resolve; });
  const waiting = stall.race(provider);
  stall.dispose();
  await vi.advanceTimersByTimeAsync(200);
  const receipt = { status: "cancelled", usage: { inputTokens: 17 } };
  settle(receipt);
  await expect(waiting).resolves.toBe(receipt);
  expect(vi.getTimerCount()).toBe(0);
});
