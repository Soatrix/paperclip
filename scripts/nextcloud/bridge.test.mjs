import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { run } from "./bridge.mjs";

function fixture() {
  const company = randomUUID(), agent = randomUUID(), issue = randomUUID(), revision = randomUUID();
  const config = {
    company, authMode: "bearer", paperclip: "https://board.example", authentik: "https://id.example",
    nextcloud: "https://cloud.example", bindings: [{ agent, sub: "subject", uid: "opaque" }], clientId: "client",
  };
  const roster = [{ id: agent, companyId: company, status: "idle", name: "Agent", title: "Writer" }];
  const doc = { companyId: company, issueId: issue, id: revision, key: "draft", createdByAgentId: agent,
    createdByUserId: null, format: "markdown", body: "# Example" };
  const calls = [];
  const state = { config, roster, agent, doc, calls, claims: { sub: "subject", preferred_username: "pc-" + agent },
    uid: "opaque", backend: "user_oidc", count: 0, put: 201 };
  async function request(url, options) {
    assert.equal(options.redirect, "error");
    calls.push({ url, ...options });
    if (url.endsWith("/agents")) return Response.json(roster);
    if (url.endsWith("/revisions/" + revision)) return Response.json(doc);
    if (url.includes("?username=")) return Response.json({ pagination: { count: state.count }, results: [] });
    if (url.endsWith("/core/users/")) return Response.json(JSON.parse(options.body), { status: 201 });
    if (url.endsWith("/token/")) {
      assert.equal(options.body.get("password"), agent);
      return Response.json({ access_token: "private" });
    }
    if (url.endsWith("/userinfo/")) return Response.json(state.claims);
    if (url.endsWith("/cloud/user?format=json")) return Response.json({ ocs: { meta: { status: "ok" }, data: { id: state.uid, backend: state.backend } } });
    assert.equal(url, config.nextcloud + "/remote.php/dav/files/" + state.uid + "/Paperclip/draft-" + revision + ".md");
    assert.equal(options.method, "PUT");
    assert.equal(options.headers["If-None-Match"], "*");
    assert.equal(options.headers.Authorization, config.authMode === "bearer" ? "Bearer private"
      : "Basic " + Buffer.from(state.uid + ":nc-" + agent).toString("base64"));
    assert.equal(options.body, doc.body);
    return new Response(null, { status: state.put });
  }
  state.go = (...args) => run(config, args.length ? args : ["export", issue, "draft", revision], n => n, request);
  return state;
}

test("plan and stage never activate or assign groups", async () => {
  const f = fixture();
  const [user] = await f.go("plan");
  assert.equal(f.calls.length, 1);
  assert.equal(user.is_active, false);
  assert.equal(user.groups, undefined);
  assert.equal((await f.go("stage", f.agent)).active, false);
  f.count = 1;
  await assert.rejects(f.go("stage", f.agent), /collision/);
  assert.equal(f.calls.filter(c => c.method === "POST").length, 1);
});

test("inspect subject, verify both services and export only the requested revision", async () => {
  const f = fixture();
  assert.equal((await f.go("identify", f.agent)).sub, "subject");
  assert.equal((await f.go("verify", f.agent)).uid, "opaque");
  assert.equal(f.calls.some(c => c.method === "PUT"), false);
  const result = await f.go();
  assert.equal(result.agentId, f.agent);
  assert.ok(!JSON.stringify(result).includes("private"));
  f.put = 412;
  await assert.rejects(f.go(), /412/);
});

for (const [label, change] of Object.entries({
  paused: f => f.roster[0].status = "paused",
  foreign: f => f.doc.companyId = randomUUID(),
  human: f => f.doc.createdByUserId = "person",
  unknown: f => f.doc.createdByAgentId = randomUUID(),
  unbound: f => f.config.bindings = [],
  duplicate: f => f.config.bindings.push({ agent: randomUUID(), sub: "other", uid: f.uid }),
  subject: f => f.claims.sub = "other",
  username: f => f.claims.preferred_username = "other",
  account: f => f.uid = "other",
  insecure: f => f.config.paperclip = "http://board.example",
})) {
  test("no upload on " + label, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(f.go());
    assert.equal(f.calls.some(c => c.method === "PUT"), false);
  });
}

test("app password mode checks exact OIDC UID without sending secrets to Authentik", async () => {
  const f = fixture();
  f.config.authMode = "nextcloud-app-password";
  await assert.rejects(f.go(), /Unexpected OIDC/);
  f.uid = "pc-" + f.agent;
  f.config.bindings = [{ agent: f.agent, uid: f.uid }];
  assert.equal((await f.go()).uid, f.uid);
  assert.ok(!f.calls.some(c => c.url.startsWith(f.config.authentik)));
});

test("reject local Nextcloud users and missing backend evidence", async () => {
  for (const backend of ["Database", undefined]) {
    const f = fixture();
    f.backend = backend;
    await assert.rejects(f.go(), /OIDC backend/);
    assert.ok(!f.calls.some(c => c.method === "PUT"));
  }
});
