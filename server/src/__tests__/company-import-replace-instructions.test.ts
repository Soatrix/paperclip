import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { agents, authUsers, companyMemberships, companySkills, createDb } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { companyPortabilityService } from "../services/company-portability.js";
import { companySkillService } from "../services/company-skills.js";
import { agentInstructionsService } from "../services/agent-instructions.js";

const support = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = support.supported ? describe : describe.skip;

const COMPANY_MD = '---\nschema: "agentcompanies/v1"\nname: "Replace Co"\n---\n';
const PAPERCLIP_YAML = "schemaVersion: 7\nagents:\n  writer:\n    adapterType: claude_local\n";

function writerPackage(entryBody: string, supporting: Record<string, string>, extra: Record<string, string> = {}) {
  const files: Record<string, string> = {
    "COMPANY.md": COMPANY_MD,
    "agents/writer/AGENTS.md": `---\nname: "Writer"\nrole: engineer\n---\n\n${entryBody}\n`,
    ".paperclip.yaml": PAPERCLIP_YAML,
    ...extra,
  };
  for (const [name, content] of Object.entries(supporting)) files[`agents/writer/${name}`] = content;
  return files;
}

describeEmbeddedPostgres("company import over existing agents", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let home: string;
  const previousHome = process.env.PAPERCLIP_HOME;
  const userId = randomUUID();

  beforeAll(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "import-replace-instructions-")));
    process.env.PAPERCLIP_HOME = home;
    database = await startEmbeddedPostgresTestDatabase("import-replace-instructions-");
    db = createDb(database.connectionString);
    await db.insert(authUsers).values({ id: userId, name: "Board", email: `${userId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
  }, 90_000);

  afterAll(async () => {
    if (previousHome === undefined) delete process.env.PAPERCLIP_HOME; else process.env.PAPERCLIP_HOME = previousHome;
    await database?.cleanup();
    if (home) await fs.rm(home, { recursive: true, force: true });
  });

  async function seedCompany(files: Record<string, string>) {
    const portability = companyPortabilityService(db);
    const seeded = await portability.importBundle({
      source: { type: "inline", rootPath: "replace-co", files },
      include: { company: true, agents: true, projects: false, issues: false, skills: true },
      target: { mode: "new_company", newCompanyName: `Replace Co ${randomUUID().slice(0, 6)}` },
      collisionStrategy: "rename",
    }, userId);
    const companyId = seeded.company.id;
    const [membership] = await db.select().from(companyMemberships)
      .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalId, userId)));
    if (!membership) {
      await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: userId, membershipRole: "owner" });
    }
    return companyId;
  }

  it("replaces an existing agent's instruction files on a replace import", async () => {
    const companyId = await seedCompany(writerPackage("Version one.", { "NOTES.md": "Old notes.", "STALE.md": "Remove me." }));
    const [before] = await db.select().from(agents).where(eq(agents.companyId, companyId));
    expect(before?.name).toBe("Writer");

    const result = await companyPortabilityService(db).importBundle({
      source: { type: "inline", rootPath: "replace-co", files: writerPackage("Version two.", { "NOTES.md": "New notes.", "EXTRA.md": "Added." }) },
      include: { company: true, agents: true, projects: false, issues: false, skills: true },
      target: { mode: "existing_company", companyId },
      collisionStrategy: "replace",
    }, userId);

    expect(result.warnings.filter((warning) => warning.includes("instructions bundle"))).toEqual([]);
    const [after] = await db.select().from(agents).where(eq(agents.companyId, companyId));
    expect(after?.id).toBe(before?.id);
    const instructions = agentInstructionsService(db);
    const bundle = await instructions.getBundle(after!);
    expect(bundle.files.map((file) => file.path).sort()).toEqual(["AGENTS.md", "EXTRA.md", "NOTES.md"]);
    expect((await instructions.readFile(after!, "AGENTS.md")).content).toContain("Version two.");
    expect((await instructions.readFile(after!, "NOTES.md")).content).toBe("New notes.");
  });

  it("resolves exported built-in skill stubs to the instance's own copy", async () => {
    const companyId = await seedCompany(writerPackage("Version one.", {}));
    const skills = companySkillService(db);
    const bundled = (await skills.listFull(companyId)).find((skill) => skill.key === "paperclipai/paperclip/paperclip");
    expect(bundled).toBeDefined();

    // Exports of built-in skills carry a reference stub. A server without a git
    // checkout writes `commit: null`. The stub body here differs from the
    // instance's copy: an import must never write it over that copy.
    const stub = [
      "---",
      'name: "paperclip"',
      'slug: "paperclip"',
      "metadata:",
      "  sources:",
      "    -",
      '      kind: "github-dir"',
      "      commit: null",
      '      path: "skills/paperclip"',
      '      repo: "paperclipai/paperclip"',
      '      trackingRef: "master"',
      '      url: "https://github.com/paperclipai/paperclip/tree/master/skills/paperclip"',
      'key: "paperclipai/paperclip/paperclip"',
      "---",
      "",
      "# Replaced by an import",
      "",
    ].join("\n");
    const files = writerPackage("Version two.", {}, { "skills/paperclipai/paperclip/paperclip/SKILL.md": stub });

    const result = await companyPortabilityService(db).importBundle({
      source: { type: "inline", rootPath: "replace-co", files },
      include: { company: true, agents: true, projects: false, issues: false, skills: true },
      target: { mode: "existing_company", companyId },
      collisionStrategy: "replace",
    }, userId);

    expect(result.company.id).toBe(companyId);
    const [afterSkill] = await db.select().from(companySkills)
      .where(and(eq(companySkills.companyId, companyId), eq(companySkills.key, "paperclipai/paperclip/paperclip")));
    expect(afterSkill?.markdown).toBe(bundled!.markdown);
  });
});
