import { createHash } from "node:crypto";
const mod = await import("./src/semantic-tools/catalog.ts");
const catalog = mod.canonicalCapabilitySemanticCatalog();
const hash = createHash("sha256").update(catalog).digest("hex");
console.log("catalog string length:", catalog.length);
console.log("NEW catalogSha256: sha256:" + hash);
