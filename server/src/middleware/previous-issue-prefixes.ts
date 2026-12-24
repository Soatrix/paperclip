import type { RequestHandler } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import { activityLog, companies, type Db } from "@paperclipai/db";
import { logger } from "./logger.js";

/** Path segments that are followed by a task identifier. */
const TASK_SEGMENTS = new Set(["issues", "tasks"]);

type PreviousPrefixes = ReadonlyMap<string, string>;
const prefixesByDb = new WeakMap<object, PreviousPrefixes>();

/**
 * Reads which issue prefixes organizations used before, and what each one is now.
 *
 * Every prefix change records its previous prefix in the activity log, so no
 * separate table is needed. A prefix that another organization uses today is
 * left out: its links belong to that organization.
 */
export async function loadPreviousIssuePrefixes(db: Db): Promise<void> {
  const previous = sql<string>`${activityLog.details} ->> 'previousIssuePrefix'`;
  const changes = await db
    .select({ previous, current: companies.issuePrefix })
    .from(activityLog)
    .innerJoin(companies, eq(companies.id, activityLog.companyId))
    .where(and(
      eq(activityLog.entityType, "company"),
      eq(activityLog.action, "company.updated"),
      sql`${previous} is not null`,
      sql`not exists (select 1 from ${companies} in_use where in_use.issue_prefix = ${previous})`,
    ))
    .orderBy(asc(activityLog.createdAt));
  prefixesByDb.set(db, new Map(changes.map((change) => [change.previous.toUpperCase(), change.current])));
}

/** The prefixes the organization with this current prefix used before. */
export function previousIssuePrefixesOf(db: object, currentPrefix: string): string[] {
  const prefixes = prefixesByDb.get(db);
  if (!prefixes?.size) return [];
  return [...prefixes].filter(([, current]) => current === currentPrefix).map(([previous]) => previous);
}

/** Returns the path with previous prefixes replaced, or null when it holds none. */
export function rewritePreviousIssuePrefixes(path: string, prefixes: PreviousPrefixes): string | null {
  const segments = path.split("/");
  const isApi = segments[1] === "api";
  let changed = false;
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index]!;
    let next: string | undefined;
    if (index === 1 && !isApi) next = prefixes.get(segment.toUpperCase());
    else if (TASK_SEGMENTS.has(segments[index - 1]!.toLowerCase())) {
      const match = /^([a-z][a-z0-9]*)(-\d+)$/i.exec(segment);
      const current = match && prefixes.get(match[1]!.toUpperCase());
      if (current) next = `${current}${match[2]}`;
    }
    if (next === undefined) continue;
    segments[index] = next;
    changed = true;
  }
  return changed ? segments.join("/") : null;
}

/**
 * Keeps links and task numbers from before an issue prefix change working.
 * API calls are answered in place; page links are sent to the current address.
 */
export function previousIssuePrefixMiddleware(db: Db): RequestHandler {
  void loadPreviousIssuePrefixes(db).catch((err: unknown) => {
    logger.warn({ err }, "Could not load previous issue prefixes; links that use one will not open");
  });
  return (req, res, next) => {
    const prefixes = prefixesByDb.get(db);
    if (!prefixes?.size) return next();
    const queryStart = req.url.indexOf("?");
    const path = queryStart === -1 ? req.url : req.url.slice(0, queryStart);
    const rewritten = rewritePreviousIssuePrefixes(path, prefixes);
    if (rewritten === null) return next();
    const url = `${rewritten}${queryStart === -1 ? "" : req.url.slice(queryStart)}`;
    if (path.startsWith("/api/")) {
      req.url = url;
      return next();
    }
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    res.set("Cache-Control", "no-store");
    res.redirect(302, url);
  };
}
