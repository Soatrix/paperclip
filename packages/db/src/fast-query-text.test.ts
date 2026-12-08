import { and, desc, eq, inArray, or, Placeholder, SQL, sql } from "drizzle-orm";
import { alias, PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterEach, describe, expect, it } from "vitest";
import { createFastQueryText, createFastSelection } from "./fast-query-text.js";
import { agents, heartbeatRuns, issues } from "./schema/index.js";

// No test here connects: toSQL() only writes the query text.
const db = drizzle.mock();
const at = new Date("2026-01-02T03:04:05.000Z");
const parent = alias(issues, "parent");

const queries: Record<string, () => { toSQL(): unknown }> = {
  "every column": () => db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, "a")).for("update"),
  "chosen columns": () => db.select({ id: issues.id, status: issues.status }).from(issues),
  "every column in another order": () => db.select({ name: agents.name, id: agents.id }).from(agents),
  "a join of whole tables": () => db.select().from(issues).leftJoin(agents, eq(agents.id, issues.assigneeAgentId)),
  "an aliased table": () => db.select().from(parent).innerJoin(issues, eq(issues.parentId, parent.id)),
  "only an aliased table": () => db.select().from(parent),
  "nested conditions": () => db.select().from(issues).where(and(eq(issues.companyId, "c"),
    or(inArray(issues.status, ["todo", "done"]), sql`${issues.id} in (select ${heartbeatRuns.issueId} from ${heartbeatRuns} where ${heartbeatRuns.status} = ${"x"})`)))
    .orderBy(desc(issues.updatedAt)).limit(5).offset(2),
  "a subquery": () => {
    const latest = db.select({ id: heartbeatRuns.id, n: sql<number>`count(*)`.as("n") }).from(heartbeatRuns).groupBy(heartbeatRuns.id).as("latest");
    return db.select().from(latest).where(eq(latest.n, 3));
  },
  "a common table expression": () => {
    const recent = db.$with("recent").as(db.select({ id: issues.id }).from(issues));
    return db.with(recent).select().from(recent);
  },
  "a union": () => db.select({ id: issues.id }).from(issues).union(db.select({ id: agents.id }).from(agents)),
  "an insert": () => db.insert(agents).values({ companyId: "c", name: "n", adapterConfig: { a: [1, null] } }).returning(),
  "an upsert": () => db.insert(agents).values({ companyId: "c", name: "n" }).onConflictDoUpdate({ target: agents.id, set: { name: sql`excluded.name` } }),
  "an update": () => db.update(heartbeatRuns).set({ status: "x", updatedAt: at, resultJson: { a: 1 }, error: null }).where(eq(heartbeatRuns.id, "a")).returning(),
  "an update from SQL": () => db.update(issues).set({ title: sql`${issues.title} || ${"!"}` }).where(eq(issues.id, "a")),
  "a delete": () => db.delete(issues).where(eq(issues.id, "a")).returning({ id: issues.id }),
  "inlined values": () => db.select({ v: sql`${"it's"}::text || ${4} || ${null}`.inlineParams() }).from(issues),
  "a placeholder": () => db.select().from(issues).where(eq(issues.id, sql.placeholder("id"))),
  "a typed placeholder": () => db.select().from(issues).where(eq(issues.id, new Placeholder("id"))),
  "raw, quoted and empty fragments": () => db.select({ v: sql`${sql.raw("1")} + ${sql.identifier('a"b')} ${undefined} ${sql.empty()}` }).from(issues),
  "a list and a date": () => db.select({ v: sql`x in ${["a", "b"]} and t < ${at.toISOString()}` }).from(issues),
  "an exists query": () => db.select().from(issues).where(sql`exists ${db.select().from(agents).where(eq(agents.id, issues.assigneeAgentId))}`),
};

type Method = (...args: never[]) => unknown;
const text = SQL.prototype as unknown as Record<"buildQueryFromSourceParams", Method>;
const dialect = PgDialect.prototype as unknown as Record<"buildSelection", Method>;
const drizzleText = text.buildQueryFromSourceParams;
const drizzleSelection = dialect.buildSelection;

function installFast() {
  let calls = 0;
  const fastText: Method = createFastQueryText(drizzleText as never);
  text.buildQueryFromSourceParams = function (this: unknown, ...args: never[]) { calls += 1; return fastText.apply(this, args); };
  dialect.buildSelection = createFastSelection(drizzleSelection as never) as Method;
  return () => calls;
}

describe("fast query text", () => {
  afterEach(() => {
    text.buildQueryFromSourceParams = drizzleText;
    dialect.buildSelection = drizzleSelection;
  });

  for (const [name, build] of Object.entries(queries)) {
    it(`writes ${name} exactly as Drizzle does`, () => {
      const expected = build().toSQL();
      const calls = installFast();
      expect(build().toSQL()).toEqual(expected);
      // A second write uses the saved column list.
      expect(build().toSQL()).toEqual(expected);
      expect(calls()).toBeGreaterThan(0);
    });
  }

  it("keeps parameter types", () => {
    const query = sql`${sql.param(at, heartbeatRuns.updatedAt)} ${sql.param("a", heartbeatRuns.id)} ${"b"}`;
    const expected = new PgDialect().sqlToQuery(query);
    installFast();
    expect(new PgDialect().sqlToQuery(query)).toEqual(expected);
  });
});
