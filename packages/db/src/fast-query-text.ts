import { Column, getTableColumns, is, Name, Param, Placeholder, SQL, StringChunk, Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

type Config = {
  casing: { getColumnCasing(column: Column): string };
  escapeName(name: string): string;
  escapeParam(index: number, value: unknown): string;
  prepareTyping?(encoder: unknown): string;
  inlineParams?: boolean;
  paramStartIndex?: { value: number };
  invokeSource?: string;
};
type Query = { sql: string; params: unknown[]; typings?: string[] };
type Build = (this: SQL, chunks: unknown[], config: Config) => Query;
type Buildable = { buildQueryFromSourceParams: Build };

enum Kind { Other, Text, Name, Sql, Table, Column, Param }

const tableName = Symbol.for("drizzle:Name");
const tableSchema = Symbol.for("drizzle:Schema");
const tableIsAlias = Symbol.for("drizzle:IsAlias");
const installed = Symbol.for("paperclip:fastQueryText");

// Drizzle's `is` depends only on a value's prototype chain, so one answer holds
// for every value with the same prototype.
const kinds = new WeakMap<object, Kind>();

function classify(chunk: object): Kind {
  if (is(chunk, StringChunk)) return Kind.Text;
  if (is(chunk, Name)) return Kind.Name;
  if (is(chunk, SQL)) return Kind.Sql;
  if (is(chunk, Table)) return Kind.Table;
  if (is(chunk, Column)) return Kind.Column;
  if (is(chunk, Param)) return Kind.Param;
  return Kind.Other;
}

function kindOf(chunk: unknown): Kind {
  if (chunk === null || typeof chunk !== "object" || Array.isArray(chunk)) return Kind.Other;
  const prototype = Object.getPrototypeOf(chunk) as object | null;
  if (prototype === null) return Kind.Other;
  let kind = kinds.get(prototype);
  if (kind === undefined) { kind = classify(chunk); kinds.set(prototype, kind); }
  return kind;
}

function qualifiedName(table: object, config: Pick<Config, "escapeName">): string {
  const { [tableSchema]: schema, [tableName]: name, [tableIsAlias]: alias } = table as Record<symbol, string | undefined>;
  return schema === undefined || alias ? config.escapeName(name!) : `${config.escapeName(schema)}.${config.escapeName(name!)}`;
}

/**
 * Drizzle writes the text of every query from its fragments, and tests each
 * fragment against up to twelve classes to learn what it is. A failed test walks
 * the fragment's class chain, and every fragment allocates its own result. For
 * Paperclip that is a large share of server CPU. This writes the same text and
 * parameters, but remembers the class of each kind of fragment and appends to one
 * result. Any other fragment goes to Drizzle's own code.
 */
export function createFastQueryText(original: Build): Build {
  function append(owner: SQL, out: Query, chunks: readonly unknown[], config: Config, inline: boolean, index: { value: number }): void {
    for (const chunk of chunks) {
      switch (kindOf(chunk)) {
        case Kind.Text: {
          const { value } = chunk as StringChunk;
          out.sql += value.length === 1 ? value[0] : value.join("");
          continue;
        }
        case Kind.Name:
          out.sql += config.escapeName((chunk as Name).value);
          continue;
        case Kind.Sql: {
          const nested = chunk as unknown as { queryChunks: unknown[]; shouldInlineParams: boolean };
          append(owner, out, nested.queryChunks, config, inline || nested.shouldInlineParams, index);
          continue;
        }
        case Kind.Table:
          out.sql += qualifiedName(chunk as object, config);
          continue;
        case Kind.Column: {
          const column = chunk as Column;
          const name = config.escapeName(config.casing.getColumnCasing(column));
          out.sql += config.invokeSource === "indexes" ? name : `${qualifiedName(column.table, config)}.${name}`;
          continue;
        }
        case Kind.Param: {
          const { value, encoder } = chunk as Param;
          if (inline || (typeof value === "object" && value !== null && is(value, Placeholder))) break;
          const mapped = value === null ? null : encoder.mapToDriverValue(value);
          if (typeof mapped === "object" && mapped !== null && is(mapped, SQL)) {
            append(owner, out, [mapped], config, inline, index);
            continue;
          }
          out.sql += config.escapeParam(index.value++, mapped);
          out.params.push(mapped);
          (out.typings ??= []).push(config.prepareTyping ? config.prepareTyping(encoder) : "none");
          continue;
        }
      }
      const query = original.call(owner, [chunk], { ...config, inlineParams: inline, paramStartIndex: index });
      out.sql += query.sql;
      for (const param of query.params) out.params.push(param);
      if (query.typings?.length) for (const typing of query.typings) (out.typings ??= []).push(typing);
    }
  }
  return function buildQueryFromSourceParams(chunks, config) {
    const out: Query = { sql: "", params: [] };
    const { shouldInlineParams } = this as unknown as { shouldInlineParams: boolean };
    append(this, out, chunks, config, Boolean(config.inlineParams || shouldInlineParams), config.paramStartIndex ?? { value: 0 });
    return out;
  };
}

type SelectedField = { path: string[]; field: unknown };
type BuildSelection = (this: SelectionDialect, fields: SelectedField[], options?: { isSingleTable?: boolean }) => SQL;
type SelectionDialect = Pick<Config, "casing" | "escapeName"> & { buildSelection: BuildSelection };

/**
 * `select().from(table)` and `returning()` list every column of a table. That list
 * never changes, so write it once for each table. Any other selection, and any
 * aliased table, goes to Drizzle's own code.
 */
export function createFastSelection(original: BuildSelection): BuildSelection {
  const texts = new WeakMap<object, WeakMap<object, { qualified?: string; bare?: string }>>();
  return function buildSelection(fields, options = {}) {
    const first = fields[0]?.field;
    if (!first || kindOf(first) !== Kind.Column) return original.call(this, fields, options);
    const { table } = first as Column;
    if ((table as unknown as Record<symbol, unknown>)[tableIsAlias]) return original.call(this, fields, options);
    const columns = Object.values(getTableColumns(table));
    if (columns.length !== fields.length || !columns.every((column, index) => column === fields[index]!.field)) {
      return original.call(this, fields, options);
    }
    let tables = texts.get(this);
    if (!tables) texts.set(this, tables = new WeakMap());
    let text = tables.get(table);
    if (!text) tables.set(table, text = {});
    const key = options.isSingleTable ? "bare" : "qualified";
    text[key] ??= columns.map(column => {
      const name = this.escapeName(this.casing.getColumnCasing(column));
      return options.isSingleTable ? name : `${qualifiedName(table, this)}.${name}`;
    }).join(", ");
    return new SQL([new StringChunk(text[key])]);
  };
}

/** Install the fast query writers once per process. */
export function installFastQueryText(): void {
  const prototype = SQL.prototype as unknown as Buildable & { [installed]?: true };
  if (prototype[installed]) return;
  prototype[installed] = true;
  // A Drizzle version without one of these methods keeps its own behavior.
  const build = prototype.buildQueryFromSourceParams;
  if (typeof build === "function") prototype.buildQueryFromSourceParams = createFastQueryText(build);
  const dialect = PgDialect.prototype as unknown as SelectionDialect;
  const select = dialect.buildSelection;
  if (typeof select === "function") dialect.buildSelection = createFastSelection(select);
}
