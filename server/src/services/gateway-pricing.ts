import { centsToUsd, unitsToCents, usdToUnits } from "@paperclipai/shared";
import type { AdapterUsageCheckpoint } from "@paperclipai/adapter-utils";

/** Published USD price per 1M tokens. */
type GatewayRates = { input: string; cachedInput: string; output: string; pricedAs: string };

// Soatrix's LiteLLM gateway serves these aliases from free NVIDIA endpoints, so
// no invoice exists. The rates are what the same model costs at a paid host.
// LiteLLM holds the same rates per deployment: change both together, and bump
// VERSION, when an alias moves to another model or a rate changes.
// Sources: https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b (DeepInfra),
// https://openrouter.ai/nvidia/nemotron-3.5-super-vl (DeepInfra, Together),
// https://docs.z.ai/guides/overview/pricing, and for the Omni model
// https://tokenfactory.nebius.com (no cached rate published: input rate used).
const VERSION = "soatrix-gateway-aud-2026-12-25";

// Soatrix reads its costs in Australian dollars. Every agent runs through the
// gateway, so the ledger's amounts, budgets and "$" are AUD for this fork, even
// where a field is named Usd. A run on a provider's own API would still be USD.
// 1 AUD = 0.6519 USD on 2026-12-24:
// https://www.rba.gov.au/statistics/frequency/exchange-rates.html
const AUD_PER_THOUSAND_USD = 1534n;
const audUnits = (usd: string) => usdToUnits(usd) * AUD_PER_THOUSAND_USD / 1000n;
const NEMOTRON_ULTRA: GatewayRates = { input: "0.5", cachedInput: "0.1", output: "2.2", pricedAs: "Nemotron 3 Ultra 550B" };
const NEMOTRON_SUPER: GatewayRates = { input: "0.15", cachedInput: "0.02", output: "0.5", pricedAs: "Nemotron 3.5 Super VL 120B" };
const NEMOTRON_NANO_OMNI: GatewayRates = { input: "0.06", cachedInput: "0.06", output: "0.24", pricedAs: "Nemotron 3 Nano Omni 30B" };
const GLM_FLASH: GatewayRates = { input: "0.15", cachedInput: "0.03", output: "0.5", pricedAs: "GLM-5.3-Flash" };

const ALIAS_RATES: Readonly<Record<string, GatewayRates>> = Object.freeze({
  "soatrix-reasoning": NEMOTRON_ULTRA,
  "soatrix-coding": NEMOTRON_SUPER,
  "soatrix-general": NEMOTRON_SUPER,
  "soatrix-fast": NEMOTRON_NANO_OMNI,
  "soatrix-glm": GLM_FLASH,
});

const isGatewayModel = (model: string | null | undefined) => /^soatrix-/i.test(model?.trim() ?? "");

function resolveRates(model: string): { rates: GatewayRates; note: string } {
  const alias = model.trim().toLowerCase().replace(/\[1m\]$/, "");
  if (Object.hasOwn(ALIAS_RATES, alias)) return { rates: ALIAS_RATES[alias], note: `${alias} priced as ${ALIAS_RATES[alias].pricedAs}` };
  // The gateway sends Claude Code's background Haiku calls to the Super model.
  if (alias.startsWith("claude-haiku-")) return { rates: NEMOTRON_SUPER, note: `${alias} priced as ${NEMOTRON_SUPER.pricedAs}` };
  return { rates: NEMOTRON_ULTRA, note: `${alias} has no rate, highest gateway rate used` };
}

function costUnits(model: string, usage: NonNullable<AdapterUsageCheckpoint["usage"]>): bigint | null {
  const { rates } = resolveRates(model);
  // Cache writes are part of inputTokens and these hosts bill them as input.
  const counts = [usage.inputTokens, usage.cachedInputTokens ?? 0, usage.outputTokens];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0)) return null;
  const numerator = [rates.input, rates.cachedInput, rates.output]
    .reduce((total, rate, index) => total + BigInt(counts[index]) * audUnits(rate), 0n);
  return (numerator + 500_000n) / 1_000_000n;
}

/** Claude Code does not know the gateway's aliases, so the cost it reports for
 * them is a Claude list price. Replace that figure, for the run and for each
 * model in it, with an estimate in AUD at the served model's own market rate.
 * Returns the same receipt when the run did not use the gateway. */
export function priceGatewayReceipt(receipt: AdapterUsageCheckpoint): AdapterUsageCheckpoint {
  const parts = receipt.usageByModel ?? [];
  const reported = receipt.costUsd != null || receipt.costUsdExact != null || receipt.cacheAdjustedCostUsd != null;
  // An unfinished receipt stays unpriced, unless it already carries a wrong price.
  if (!(receipt.complete || reported) || !receipt.usage || receipt.usageBasis !== "per_run"
    || ["subscription", "subscription_included"].includes(receipt.billingType ?? "")
    || !(isGatewayModel(receipt.model) || parts.some(part => isGatewayModel(part.model)))
    || receipt.pricingProvenance?.source === "rate_card") return receipt;

  const pricedParts = [];
  let total = 0n;
  for (const part of parts) {
    const units = costUnits(part.model, part.usage);
    if (units === null) return receipt;
    // The ledger compares the parts with the total, so add what a part stores.
    const costUsd = Number(centsToUsd(unitsToCents(units)));
    total += usdToUnits(costUsd);
    pricedParts.push({ ...part, costUsd });
  }
  if (!parts.length) {
    const units = costUnits(receipt.model ?? "", receipt.usage);
    if (units === null) return receipt;
    total = units;
  }

  const models = parts.length ? parts.map(part => part.model) : [receipt.model ?? ""];
  const single = models.length === 1 ? resolveRates(models[0]).rates : null;
  const cents = (usd: string) => unitsToCents(audUnits(usd));
  return {
    ...receipt,
    ...(parts.length ? { usageByModel: pricedParts } : {}),
    costUsd: null,
    cacheAdjustedCostUsd: null,
    costUsdExact: centsToUsd(unitsToCents(total)),
    costStatus: "estimated",
    pricingProvenance: {
      source: "rate_card",
      version: VERSION,
      evidence: ["AUD at 1.534 per USD; market price of the served model at a paid host; not an invoice, the endpoint in use is free",
        ...models.map(model => resolveRates(model).note), receipt.pricingProvenance?.evidence].filter(Boolean).join("; ").slice(0, 1000),
      ...(single ? { inputCentsPerMillion: cents(single.input), cachedInputCentsPerMillion: cents(single.cachedInput),
        outputCentsPerMillion: cents(single.output) } : {}),
    },
  };
}
