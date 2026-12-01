import { expect, it } from "vitest";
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
