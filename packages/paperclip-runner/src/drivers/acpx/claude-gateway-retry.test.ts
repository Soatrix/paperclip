import { expect, it, vi } from "vitest";
import { createSanitizedAcpxSpawnInput } from "./environment.js";
import { claudeGatewayRetryEnvironment } from "./claude-gateway-retry.js";

it.each([undefined, "10", "99999999999999999999999999", "-1", "invalid", "2.5"])(
  "caps custom gateway API retries for %s", requested => {
    expect(claudeGatewayRetryEnvironment({ ANTHROPIC_BASE_URL: "http://gateway:8082",
      CLAUDE_CODE_MAX_RETRIES: requested, CLAUDE_CODE_RETRY_WATCHDOG: "1" })).toEqual({
      CLAUDE_CODE_MAX_RETRIES: "3", CLAUDE_CODE_RETRY_WATCHDOG: "0",
    });
  });
it.each(["0", "1", "2", "3"])("preserves the lower custom gateway retry ceiling %s", requested => {
  const environment = { ANTHROPIC_BASE_URL: "https://gateway.example/v1", CLAUDE_CODE_MAX_RETRIES: requested };
  expect(claudeGatewayRetryEnvironment(environment)).toEqual({
    CLAUDE_CODE_MAX_RETRIES: requested, CLAUDE_CODE_RETRY_WATCHDOG: "0",
  });
  expect(environment.CLAUDE_CODE_MAX_RETRIES).toBe(requested);
});
it.each([undefined, "", "https://api.anthropic.com/v1", "not-a-url", "file:///tmp/gateway"])(
  "does not change a non-custom HTTP gateway route: %s", base => {
    expect(claudeGatewayRetryEnvironment({ ANTHROPIC_BASE_URL: base, CLAUDE_CODE_MAX_RETRIES: "10" })).toEqual({});
  });
it.each(["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"])(
  "does not change alternative provider mode %s", mode => {
    expect(claudeGatewayRetryEnvironment({ ANTHROPIC_BASE_URL: "https://gateway.example", [mode]: "1" })).toEqual({});
  });

it.each(["0", "1", "2", "3", "10", "bad", "\\0"])(
  "preserves only a bounded explicit Claude gateway retry setting across sanitization: %s", requested => {
    const environment = { ANTHROPIC_BASE_URL: "http://gateway:8082",
      CLAUDE_CODE_MAX_RETRIES: requested, CLAUDE_CODE_RETRY_WATCHDOG: "1" };
    const sanitized = createSanitizedAcpxSpawnInput(environment, "claude").env;
    const expected = /^[0-3]$/.test(requested) ? requested : "3";
    expect(sanitized.CLAUDE_CODE_MAX_RETRIES).toBe(expected);
    expect(sanitized.CLAUDE_CODE_RETRY_WATCHDOG).toBeUndefined();
    expect(claudeGatewayRetryEnvironment(sanitized)).toEqual({
      CLAUDE_CODE_MAX_RETRIES: expected, CLAUDE_CODE_RETRY_WATCHDOG: "0",
    });
    expect(environment.CLAUDE_CODE_MAX_RETRIES).toBe(requested);
  });

it("does not inherit an ambient cap or leak the explicit cap to unrelated provider launches", () => {
  vi.stubEnv("ANTHROPIC_BASE_URL", "http://gateway:8082");
  vi.stubEnv("CLAUDE_CODE_MAX_RETRIES", "0");
  try {
    const ambient = createSanitizedAcpxSpawnInput(undefined, "claude").env;
    expect(ambient.CLAUDE_CODE_MAX_RETRIES).toBeUndefined();
    expect(claudeGatewayRetryEnvironment(ambient).CLAUDE_CODE_MAX_RETRIES).toBe("3");
    const direct = createSanitizedAcpxSpawnInput({ ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      CLAUDE_CODE_MAX_RETRIES: "1" }, "claude").env;
    expect(direct.CLAUDE_CODE_MAX_RETRIES).toBeUndefined();
    const sibling = createSanitizedAcpxSpawnInput({ ANTHROPIC_BASE_URL: "http://gateway:8082",
      CLAUDE_CODE_MAX_RETRIES: "1" }, "codex").env;
    expect(sibling.CLAUDE_CODE_MAX_RETRIES).toBeUndefined();
    const bedrock = createSanitizedAcpxSpawnInput({ ANTHROPIC_BASE_URL: "http://gateway:8082",
      CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_MAX_RETRIES: "1" }, "claude").env;
    expect(bedrock.CLAUDE_CODE_MAX_RETRIES).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
