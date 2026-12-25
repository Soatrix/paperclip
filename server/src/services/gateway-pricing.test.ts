import { describe, expect, it } from "vitest";
import { usdToUnits } from "@paperclipai/shared";
import type { AdapterUsageCheckpoint } from "@paperclipai/adapter-utils";
import { priceAnthropicReceipt } from "./anthropic-pricing.js";
import { liveRunUsageCostCents } from "./budget-live-usage.js";

// What Claude Code 2.1.358 reports for an alias it does not know: $4 / $20.
const usage = { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 100_000 };
const receipt: AdapterUsageCheckpoint = {
  complete: true, usageBasis: "per_run", provider: "anthropic", biller: "anthropic", billingType: "metered_api",
  model: "soatrix-coding", usage, costUsd: 6, usageByModel: [{ model: "soatrix-coding", usage, costUsd: 6 }],
};
const forModel = (model: string): AdapterUsageCheckpoint => ({ ...receipt, model, usageByModel: [{ model, usage, costUsd: 6 }] });

describe("gateway receipt pricing", () => {
  it("replaces Claude Code's reported price with the served model's rate in Australian dollars", () => {
    const priced = priceAnthropicReceipt(receipt);
    expect(priced).toMatchObject({ costUsd: null, costUsdExact: "0.306800000", costStatus: "estimated",
      usageByModel: [{ model: "soatrix-coding", costUsd: 0.3068 }],
      pricingProvenance: { source: "rate_card", inputCentsPerMillion: "23.0100000", outputCentsPerMillion: "76.7000000" } });
    expect(priced.pricingProvenance?.evidence).toContain("not an invoice");
    expect(receipt.costUsd).toBe(6);
  });

  it.each([
    ["soatrix-reasoning", "1.104480000"], ["soatrix-general", "0.306800000"], ["soatrix-fast", "0.128856000"],
    ["soatrix-glm", "0.306800000"], ["soatrix-glm[1m]", "0.306800000"],
  ])("prices %s", (model, expected) => {
    expect(priceAnthropicReceipt(forModel(model)).costUsdExact).toBe(expected);
  });

  it("charges cached input at the cached rate", () => {
    const cached = { inputTokens: 0, cachedInputTokens: 1_000_000, outputTokens: 0 };
    expect(priceAnthropicReceipt({ ...receipt, usage: cached, usageByModel: undefined }).costUsdExact).toBe("0.030680000");
  });

  it("prices background Haiku calls as the gateway model and keeps parts equal to the total", () => {
    const odd = { inputTokens: 1_234_567, cachedInputTokens: 7_654_321, outputTokens: 98_765 };
    const priced = priceAnthropicReceipt({ ...receipt, model: "mixed", usage: {
      inputTokens: usage.inputTokens + odd.inputTokens, cachedInputTokens: odd.cachedInputTokens, outputTokens: usage.outputTokens + odd.outputTokens,
    }, usageByModel: [{ model: "soatrix-reasoning", usage, costUsd: 6 }, { model: "claude-haiku-4-5-20251001", usage: odd, costUsd: 3 }] });
    const parts = priced.usageByModel!.reduce((sum, part) => sum + usdToUnits(part.costUsd), 0n);
    expect(parts).toBe(usdToUnits(priced.costUsdExact!));
    expect(priced.costUsdExact).toBe("1.699141190");
  });

  it("uses the highest gateway rate for an alias without one", () => {
    const priced = priceAnthropicReceipt(forModel("soatrix-new"));
    expect(priced.costUsdExact).toBe("1.104480000");
    expect(priced.pricingProvenance?.evidence).toContain("soatrix-new has no rate");
  });

  it("projects a running agent's spend at the same rate", () => {
    expect(liveRunUsageCostCents({ ...receipt, complete: false, costUsd: null, usageByModel: undefined })).toBe("30.6800000");
  });

  it("leaves an unfinished receipt unpriced unless it already carries Claude Code's price", () => {
    const unfinished = { ...receipt, complete: false };
    expect(priceAnthropicReceipt(unfinished)).toMatchObject({ complete: false, costUsd: null, costUsdExact: "0.306800000" });
    const unpriced = { ...unfinished, costUsd: null, usageByModel: undefined };
    expect(priceAnthropicReceipt(unpriced)).toBe(unpriced);
  });

  it("is applied once and leaves real Claude runs and subscriptions alone", () => {
    const priced = priceAnthropicReceipt(receipt);
    expect(priceAnthropicReceipt(priced)).toBe(priced);
    const claude = forModel("claude-haiku-4-5");
    expect(priceAnthropicReceipt(claude)).toBe(claude);
    const subscription = { ...receipt, billingType: "subscription" as const };
    expect(priceAnthropicReceipt(subscription)).toBe(subscription);
  });
});
