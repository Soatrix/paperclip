import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Read only a local, unredacted LiteLLM model_list. Never print the input,
// exception text, secret fingerprints, URLs, or operator-supplied names.
export function checkBindings(config, credentialName) {
  if (!credentialName?.trim() || !Array.isArray(config?.model_list)) {
    throw new Error("invalid configuration");
  }
  const findings = [];
  let checked = 0;
  for (const [index, row] of config.model_list.entries()) {
    const params = row?.litellm_params;
    if (typeof params?.model !== "string" || !params.model.trim()) {
      throw new Error("invalid deployment");
    }
    if (!params.model.startsWith("nvidia_nim/")) continue;
    checked++;
    if (params.litellm_credential_name !== credentialName) {
      findings.push({ index, reason: "missing or unexpected credential binding" });
    }
    if (Object.hasOwn(params, "api_key")) {
      findings.push({ index, reason: "inline api_key field present" });
    }
  }
  if (!checked) throw new Error("no matching deployments");
  return { checked, findings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = checkBindings(JSON.parse(readFileSync(0, "utf8")), process.argv[2]);
    console.log(JSON.stringify(result));
    if (result.findings.length) process.exitCode = 1;
  } catch {
    console.error("Supply the expected credential name and a valid JSON model_list with NVIDIA NIM deployments on stdin.");
    process.exitCode = 2;
  }
}
