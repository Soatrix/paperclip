import test from "node:test";
import assert from "node:assert/strict";
import { qualify } from "./soatrix-vitest-qualification.mjs";
const passed = { title: "acknowledged operator Stop", status: "passed" };
const skipped = { title: "unrelated test", status: "pending" };
const suite = (file, assertionResults = [passed]) => ({ name: "/checkout/" + file, assertionResults });
const a = "src/a.test.ts", b = "src/b.test.ts";
test("requires each named suite, with passing tests", () => {
  assert.equal(qualify([suite(a), suite(b)], [a,b]).length, 2);
  assert.throws(() => qualify([], [a,b]));
  assert.throws(() => qualify([suite(a), suite(a)], [a,b]));
  assert.throws(() => qualify([suite(a), suite("src/unexpected.test.ts")], [a,b]));
  assert.throws(() => qualify([suite(a, [])], [a]));
  assert.throws(() => qualify([suite(a, [passed, skipped])], [a]));
});
test("checks filtered tests without treating intentional exclusions as failures", () => {
  const options = { pattern: /acknowledged.*Stop/, minimum: 1 };
  assert.deepEqual(qualify([suite(a,[passed,skipped])], [a], options), [{file:a,passed:1,excluded:1}]);
  assert.throws(() => qualify([suite(a,[skipped])], [a], options));
  assert.throws(() => qualify([suite(a,[{...passed,status:"pending"},skipped])], [a], options));
  assert.throws(() => qualify([suite(a,[passed,skipped])], [a], {...options,minimum:2}));
  assert.throws(() => qualify([suite(a,[passed,{...skipped,status:"passed"}])], [a], options));
});
