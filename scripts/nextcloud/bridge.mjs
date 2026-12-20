// Operator-only, one-shot export. Never install admin credentials in an agent runtime.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

class BridgeError extends Error {}

function check(value, message) {
  if (!value) throw new BridgeError(message);
  return value;
}

function uuid(id) {
  check(typeof id === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id), "Invalid UUID");
  return id;
}

export function profile(company, agent) {
  const id = uuid(agent.id);
  check(agent.companyId === uuid(company), "Wrong company");
  check(["idle", "running"].includes(agent.status), "Agent unavailable");
  check(typeof agent.name === "string" && agent.name.trim(), "Missing name");
  return {
    username: "pc-" + id,
    name: [agent.name, agent.title, "AI agent"].filter(Boolean).join(" — "),
    type: "service_account",
    is_active: false,
    attributes: { paperclip_company: company, paperclip_agent: id, job_title: agent.title || "" },
  };
}

function origin(value) {
  const url = new URL(value);
  check(url.protocol === "https:" && url.origin === value, "Use a bare HTTPS origin");
  return value;
}

export async function run(config, args, secret, request = fetch) {
  const { company, paperclip, authentik, nextcloud, bindings = [] } = config;
  const [action, id, key, revision] = args;
  check(["plan", "stage", "identify", "verify", "export"].includes(action), "Invalid action");
  check(args.length === (action === "plan" ? 1 : action === "export" ? 4 : 2), "Invalid arguments");
  check(new Set([paperclip, authentik, nextcloud].map(origin)).size === 3, "Use distinct origins");
  async function call(base, path, options, expected = 200) {
    const response = await request(base + path, {
      ...options, redirect: "error", signal: AbortSignal.timeout(20000),
    });
    check(response.status === expected, "Request failed at " + base + " HTTP " + response.status);
    return expected === 201 && base === nextcloud ? null : response.json();
  }
  const bearer = token => ({ Authorization: "Bearer " + check(token, "Missing token") });
  const pc = path => call(paperclip, "/api" + path, { headers: bearer(secret("paperclip")) });
  const roster = await pc("/companies/" + uuid(company) + "/agents");
  check(Array.isArray(roster) && new Set(roster.map(a => a.id)).size === roster.length, "Invalid roster");
  if (action === "plan") {
    return roster.map(agent => ["idle", "running"].includes(agent.status)
      ? profile(company, agent) : { skipped: agent.id, status: agent.status });
  }

  let agentId = uuid(id);
  let doc;
  if (action === "export") {
    check(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key), "Invalid key");
    doc = await pc("/issues/" + id + "/documents/" + key + "/revisions/" + uuid(revision));
    check(doc.companyId === company && doc.issueId === id && doc.key === key && doc.id === revision,
      "Wrong revision");
    check(doc.createdByUserId === null && doc.format === "markdown" && typeof doc.body === "string",
      "Only agent-authored Markdown is supported");
    agentId = uuid(doc.createdByAgentId);
  }
  const user = profile(company, check(roster.find(a => a.id === agentId), "Unknown agent"));
  if (action === "stage") {
    const path = "/api/v3/core/users/";
    const headers = bearer(secret("authentik-admin"));
    const existing = await call(authentik, path + "?username=" + user.username, { headers });
    check(existing.pagination?.count === 0 && existing.results?.length === 0, "Identity collision");
    const created = await call(authentik, path, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(user),
    }, 201);
    check(created.username === user.username && created.is_active === false && created.type === user.type,
      "Inspect staged account in Authentik");
    return { action, agentId, username: user.username, active: false };
  }

  const appPassword = config.authMode === "nextcloud-app-password";
  check(appPassword || config.authMode === "bearer", "Choose an explicit authentication mode");
  check(!appPassword || action !== "identify", "Use the verified OIDC username mapping");
  for (const field of appPassword ? ["agent", "uid"] : ["agent", "sub", "uid"]) {
    const values = bindings.map(b => check(typeof b[field] === "string" && b[field].trim(), "Missing binding"));
    check(new Set(values).size === bindings.length, "Duplicate binding");
  }
  const binding = bindings.find(b => b.agent === agentId);
  if (action !== "identify") {
    check(binding, "No approved binding");
    check(/^[a-zA-Z0-9_@-][a-zA-Z0-9_@.-]{0,127}$/.test(binding.uid), "Invalid Nextcloud UID");
  }
  let headers;
  if (appPassword) {
    // Only for providers with unprefixed, unhashed preferred_username mapping.
    check(binding.uid === user.username, "Unexpected OIDC username");
    const credentials = Buffer.from(binding.uid + ":" + secret("nc-" + agentId)).toString("base64");
    headers = { Authorization: "Basic " + credentials };
  } else {
    const token = await call(authentik, "/application/o/token/", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials", client_id: check(config.clientId, "Missing client ID"),
        username: user.username, password: secret(agentId), scope: "openid profile",
      }),
    });
    headers = bearer(token.access_token);
    const claims = await call(authentik, "/application/o/userinfo/", { headers });
    check(claims.preferred_username === user.username && typeof claims.sub === "string" && claims.sub, "SSO identity mismatch");
    if (action === "identify") return { agent: agentId, username: user.username, sub: claims.sub };
    check(claims.sub === binding.sub, "SSO subject mismatch");
  }
  const { ocs } = await call(nextcloud, "/ocs/v2.php/cloud/user?format=json", {
    headers: { ...headers, "OCS-APIRequest": "true" },
  });
  check(ocs?.meta?.status === "ok" && ocs.data?.id === binding.uid, "Nextcloud identity mismatch");
  check(ocs.data.backend === "user_oidc", "Cannot verify Nextcloud OIDC backend");
  const audit = { action, company, agentId, username: user.username, uid: binding.uid };
  if (!doc) return audit;
  const filename = key + "-" + revision + ".md";
  const path = "/remote.php/dav/files/" + encodeURIComponent(binding.uid) + "/Paperclip/" + filename;
  await call(nextcloud, path, {
    method: "PUT", headers: { ...headers, "Content-Type": "text/markdown; charset=utf-8", "If-None-Match": "*" },
    body: doc.body,
  }, 201);
  return { ...audit, issue: id, revision, filename, timestamp: new Date().toISOString() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, ...args] = process.argv.slice(2);
    const config = JSON.parse(readFileSync(file, "utf8"));
    const secret = name => check(readFileSync(config.secretDir + "/" + name, "utf8").trim(), "Empty secret");
    console.log(JSON.stringify(await run(config, args, secret), null, 2));
  } catch (error) {
    // Never print provider bodies, input files, tokens, or URLs with query parameters.
    console.error(error instanceof BridgeError ? error.message : "Bridge failed. Check configuration, connectivity and secret mounts.");
    process.exitCode = 1;
  }
}
