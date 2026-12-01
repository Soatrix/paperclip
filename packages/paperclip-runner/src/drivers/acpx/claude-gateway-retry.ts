// The custom gateway already owns upstream throttling/backoff; do not let
// every Claude harness multiply that work with its own long retry sequence.
// Claude Code documents these launch environment settings:
// https://code.claude.com/docs/en/env-vars#environment-variables
export const CLAUDE_GATEWAY_MAX_RETRIES = 3;

export function claudeGatewayRetryEnvironment(environment: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  const base = environment.ANTHROPIC_BASE_URL?.trim();
  if (!base) return {};
  // Do not change the built-in Anthropic route or other provider modes.
  if (["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]
      .some(key => environment[key] === "1" || environment[key] === "true")) return {};
  let url: URL;
  try { url = new URL(base); } catch { return {}; }
  if (!["http:", "https:"].includes(url.protocol) || url.hostname === "api.anthropic.com") return {};
  const selected = environment.CLAUDE_CODE_MAX_RETRIES?.trim();
  const retries = selected && /^\d+$/.test(selected)
    ? Math.min(Number(selected), CLAUDE_GATEWAY_MAX_RETRIES) : CLAUDE_GATEWAY_MAX_RETRIES;
  return {
    CLAUDE_CODE_MAX_RETRIES: String(retries),
    // The unbounded Claude retry watchdog would override the retry cap.
    // Paperclip retains its independent execution watchdog and recovery gates.
    CLAUDE_CODE_RETRY_WATCHDOG: "0",
  };
}
