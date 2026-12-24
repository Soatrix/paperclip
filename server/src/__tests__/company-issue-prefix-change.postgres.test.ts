import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authUsers, companies, companyMemberships, createDb, issues, type Db } from "@paperclipai/db";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/error-handler.js";
import { previousIssuePrefixMiddleware, rewritePreviousIssuePrefixes } from "../middleware/previous-issue-prefixes.js";
import { companyRoutes } from "../routes/companies.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();

describe("rewritePreviousIssuePrefixes", () => {
  const prefixes = new Map([["OLDA", "OLD"]]);
  it.each([
    ["/OLDA/issues/OLDA-12", "/OLD/issues/OLD-12"],
    ["/olda/dashboard", "/OLD/dashboard"],
    ["/api/issues/OLDA-12/comments", "/api/issues/OLD-12/comments"],
    ["/api/companies/x/tasks/olda-3", "/api/companies/x/tasks/OLD-3"],
    ["/OLD/issues/OLD-12", null],
    ["/api/files/OLDA-12", null],
    ["/api/issues/OLDAB-12", null],
    ["/api/OLDA/issues", null],
  ])("%s becomes %s", (path, expected) => {
    expect(rewritePreviousIssuePrefixes(path, prefixes)).toBe(expected);
  });
});

(support.supported ? describe : describe.skip)("changing an organization's issue prefix", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: Db;

  beforeAll(async () => {
    database = await startEmbeddedPostgresTestDatabase("company-issue-prefix-");
    db = createDb(database.connectionString);
  }, 120_000);
  afterAll(async () => {
    await db?.$client.end();
    await database?.cleanup();
  }, 60_000);

  function app() {
    const server = express();
    server.use(express.json());
    server.use(previousIssuePrefixMiddleware(db));
    server.use(actorMiddleware(db, { deploymentMode: "authenticated", resolveSession: async (req) => {
      const id = req.header("x-test-session");
      return id ? { session: { id: `session-${id}` }, user: { id, name: "User", email: `${id}@example.test` } } as never : null;
    } }));
    server.use("/api/companies", companyRoutes(db));
    server.get("/api/issues/:id", (req, res) => { res.json({ id: req.params.id }); });
    server.use(errorHandler);
    return server;
  }
  async function company(issuePrefix: string) {
    const id = randomUUID();
    await db.insert(companies).values({ id, name: "Acme", issuePrefix });
    return id;
  }
  async function member(companyId: string, membershipRole: string) {
    const id = randomUUID();
    await db.insert(authUsers).values({ id, name: "User", email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: id, membershipRole, status: "active" });
    return { "x-test-session": id };
  }

  it("renumbers tasks, refuses taken prefixes and keeps old links working", async () => {
    const taken = await company("NEW");
    const companyId = await company("NEWA");
    const other = await company("OTH");
    await db.insert(issues).values([
      { companyId, title: "One", issueNumber: 1, identifier: "NEWA-1" },
      { companyId: other, title: "Other", issueNumber: 1, identifier: "OTH-1" },
    ]);
    const owner = await member(companyId, "owner");
    const server = app();
    const change = (headers: Record<string, string>, issuePrefix: string) =>
      request(server).patch(`/api/companies/${companyId}`).set(headers).send({ issuePrefix });

    expect((await change(owner, "NEW")).status).toBe(409);
    expect((await change(owner, "bad prefix")).status).toBe(400);
    expect((await change(await member(companyId, "member"), "FREE")).status).toBe(403);

    await db.delete(companies).where(eq(companies.id, taken));
    const changed = await change(owner, "NEW");
    expect(changed.status).toBe(200);
    expect(changed.body.issuePrefix).toBe("NEW");
    const identifiers = (await db.select({ identifier: issues.identifier }).from(issues)).map((row) => row.identifier).sort();
    expect(identifiers).toEqual(["NEW-1", "OTH-1"]);

    expect((await request(server).get("/api/issues/NEWA-1")).body.id).toBe("NEW-1");
    const page = await request(server).get("/NEWA/issues/NEWA-1?tab=x");
    expect([page.status, page.headers.location]).toEqual([302, "/NEW/issues/NEW-1?tab=x"]);
    const listed = await request(server).get("/api/companies?scope=accessible").set(owner);
    expect(listed.body[0].previousIssuePrefixes).toEqual(["NEWA"]);

    // A prefix that a new organization takes over stops pointing at the old one.
    const reused = await company("NEWA");
    expect((await change(owner, "NEWB")).status).toBe(200);
    expect((await request(server).get("/api/issues/NEWA-1")).body.id).toBe("NEWA-1");
    expect((await request(server).get("/api/issues/NEW-1")).body.id).toBe("NEWB-1");
    await db.delete(companies).where(eq(companies.id, reused));
  });
});
