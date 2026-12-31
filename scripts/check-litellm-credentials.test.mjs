import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkBindings } from "./check-litellm-credentials.mjs";

const model = "nvidia_nim/nvidia/example";
const entry = (params) => ({ litellm_params: { model, ...params } });
const good = entry({ litellm_credential_name: "shared" });

test("checks all NIM deployments, ignoring other providers", () => {
  const model_list = [good, entry({ model: "other/example", api_key: "other" }), good];
  assert.deepEqual(checkBindings({ model_list }, "shared"), { checked: 2, findings: [] });
});

test("rejects inline fields including placeholders and incorrect or absent bindings", () => {
  const model_list = [good, entry({ api_key: "private" }), entry({ ...good.litellm_params, api_key: null }),
    entry({ litellm_credential_name: "different" })];
  const { findings } = checkBindings({ model_list }, "shared");
  assert.deepEqual(findings.map((x) => x.index), [1, 1, 2, 3]);
  assert.ok(!JSON.stringify(findings).includes("private"));
});

test("fails closed on empty, malformed or unrelated inventories", () => {
  for (const model_list of [null, [], [null], [entry({ model: "other/name" })]]) {
    assert.throws(() => checkBindings({ model_list }, "shared"));
  }
  assert.throws(() => checkBindings({ model_list: [good] }, ""));
});

test("CLI reports pass, violation and invalid input without leaking values", () => {
  for (const [status, input] of [
    [0, JSON.stringify({ model_list: [good] })],
    [1, JSON.stringify({ model_list: [entry({ api_key: "private" })] })],
    [2, '{"private":'],
  ]) {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./check-litellm-credentials.mjs", import.meta.url)), "shared"], { input, encoding: "utf8" });
    assert.equal(r.status, status);
    assert.ok(!(r.stdout + r.stderr).includes("private"));
  }
});
