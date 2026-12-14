import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { UserError } from "./errors.js";
import { OllamaClient, type ChatMessage } from "./rag-ollama.js";
import { loadWorkspace, sqliteDatabasePath } from "./store.js";

/**
 * Default Ollama chat model for NL→SQL (separate from RAG's llama3.2:3b).
 * qwen2.5-coder:7b is code-specialized and more reliable at schema-grounded SQL
 * than small general chat models; override via askWithSql({ chatModel }).
 */
export const DEFAULT_SQL_CHAT_MODEL = "qwen2.5-coder:7b";

export type ColumnInfo = {
  name: string;
  type: string;
  notnull: boolean;
  pk: boolean;
};

export type TableSchema = {
  name: string;
  columns: ColumnInfo[];
};

export type SchemaSnapshot = {
  dbPath: string;
  tables: TableSchema[];
  /** SQL dialect the prompt and executor should use. Omitted means SQLite. */
  dialect?: "sqlite" | "postgres" | "mysql";
};

export type SqlQueryResult = {
  columns: string[];
  rows: Record<string, unknown>[];
};

export type SqlExecutor = (sql: string) => Promise<SqlQueryResult> | SqlQueryResult;

export type SqlAskResult = {
  sql: string;
  columns: string[];
  rows: Record<string, unknown>[];
  answer?: string;
};

export type SqlGenerator = (question: string, schema: SchemaSnapshot) => Promise<string>;

export type AskWithSqlOptions = {
  /** Workspace root — used to resolve the SQLite path from the plan when dbPath is omitted. */
  cwd?: string;
  /** Explicit database file path (overrides workspace lookup). */
  dbPath?: string;
  question: string;
  client?: OllamaClient;
  chatModel?: string;
  /** Inject a SQL generator (tests / offline). When omitted, tries Ollama then demo mapper. */
  generateSql?: SqlGenerator;
  onProgress?: (message: string) => void;
  /**
   * Search this schema instead of the workspace SQLite file.
   * Pair with executeQuery so Ask database follows the saved structured source.
   */
  schema?: SchemaSnapshot;
  executeQuery?: SqlExecutor;
};

/**
 * Reject anything that is not a single read-only SELECT (or WITH … SELECT).
 */
export function assertReadOnlySql(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!trimmed) throw new UserError("Generated SQL was empty.");
  if (trimmed.includes(";")) {
    throw new UserError("Only a single SELECT statement is allowed.");
  }
  if (!/^\s*(WITH|SELECT)\b/i.test(trimmed)) {
    throw new UserError("Only SELECT (or WITH … SELECT) queries are allowed.");
  }
  const dangerous = trimmed.match(
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|GRANT|REVOKE|PRAGMA)\b/i,
  );
  if (dangerous) {
    throw new UserError(`Refusing unsafe SQL (${dangerous[1]}). Only SELECT is allowed.`);
  }
  return trimmed;
}

function openReadonlyDb(dbPath: string): DatabaseSync {
  const resolved = path.resolve(dbPath);
  if (!existsSync(resolved)) {
    throw new UserError(
      `Could not find that database at ${dbPath}. Run npm run seed:shoes first, or check the SQLite path on your plan.`,
    );
  }
  try {
    return new DatabaseSync(resolved, { readOnly: true });
  } catch {
    throw new UserError(`Could not open ${dbPath}. Is it a valid SQLite file?`);
  }
}

/**
 * Inspect table/column schema via sqlite_master + PRAGMA table_info.
 */
export function inspectSchema(dbPath: string): SchemaSnapshot {
  const resolved = path.resolve(dbPath);
  const db = openReadonlyDb(dbPath);
  try {
    const tableRows = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;

    const tables: TableSchema[] = [];
    for (const { name } of tableRows) {
      const cols = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all() as Array<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }>;
      tables.push({
        name,
        columns: cols.map((col) => ({
          name: col.name,
          type: col.type || "ANY",
          notnull: Boolean(col.notnull),
          pk: Boolean(col.pk),
        })),
      });
    }
    return { dbPath: resolved, tables };
  } finally {
    db.close();
  }
}

function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new UserError(`Unsafe table name in schema: ${name}`);
  }
  return `"${name}"`;
}

/**
 * Compact typed schema for prompts, e.g. `customers(id INTEGER, name TEXT, email TEXT)`.
 * Types come from SQLite PRAGMA table_info via inspectSchema.
 */
export function formatSchemaCompact(schema: SchemaSnapshot): string {
  if (schema.tables.length === 0) return "(no tables in this database)";
  return schema.tables
    .map((table) => {
      const cols = table.columns
        .map((c) => `${c.name} ${(c.type || "ANY").toUpperCase()}`)
        .join(", ");
      return `${table.name}(${cols})`;
    })
    .join("\n");
}

/** Known semantic notes for columns that types alone mislead (shoe-company + similar). */
const COLUMN_MEANINGS: ReadonlyArray<{ table: string; column: string; note: string }> = [
  {
    table: "orders",
    column: "discount",
    note: "dollar amount off the line (NOT a 0–1 fraction). Line total = quantity * unit_price - discount. Never use (1 - discount).",
  },
  {
    table: "orders",
    column: "unit_price",
    note: "price per unit in currency for that order line.",
  },
  {
    table: "orders",
    column: "quantity",
    note: "units purchased on the line (usually positive).",
  },
  {
    table: "products",
    column: "price",
    note: "catalog list price; prefer orders.unit_price for what was actually charged.",
  },
];

/**
 * Per-column meaning notes for tables present in the live schema.
 * Prevents mistakes like treating orders.discount as a percent.
 */
export function formatColumnMeanings(schema: SchemaSnapshot): string {
  const present = new Set(
    schema.tables.flatMap((table) => table.columns.map((c) => `${table.name.toLowerCase()}.${c.name.toLowerCase()}`)),
  );
  const lines = COLUMN_MEANINGS.filter((entry) =>
    present.has(`${entry.table.toLowerCase()}.${entry.column.toLowerCase()}`),
  ).map((entry) => `- ${entry.table}.${entry.column}: ${entry.note}`);
  if (lines.length === 0) return "";
  return `Column meanings (use these; do not invent alternate interpretations):\n${lines.join("\n")}`;
}

export function formatSchemaForPrompt(schema: SchemaSnapshot): string {
  if (schema.tables.length === 0) {
    return "(no tables in this database)";
  }
  return schema.tables
    .map((table) => {
      const cols = table.columns
        .map((c) => `  - ${c.name} (${(c.type || "ANY").toUpperCase()}${c.pk ? ", PK" : ""}${c.notnull ? ", NOT NULL" : ""})`)
        .join("\n");
      return `Table ${table.name}:\n${cols}`;
    })
    .join("\n\n");
}

/**
 * Grounded Ollama messages: live schema is required before any SQL is generated.
 * The model must only use tables/columns listed here.
 */
export function buildTextToSqlMessages(question: string, schema: SchemaSnapshot): ChatMessage[] {
  const schemaCompact = formatSchemaCompact(schema);
  const schemaBlock = formatSchemaForPrompt(schema);
  const meanings = formatColumnMeanings(schema);
  const tableList = schema.tables.map((t) => t.name).join(", ") || "(none)";
  const meaningBlock = meanings ? `${meanings}\n\n` : "";
  const dialectName = schema.dialect === "postgres" ? "PostgreSQL" : schema.dialect === "mysql" ? "MySQL" : "SQLite";
  const typeSource =
    schema.dialect === "postgres" || schema.dialect === "mysql"
      ? `${dialectName} types from information_schema`
      : "SQLite types from PRAGMA table_info";
  return [
    {
      role: "system",
      content:
        `You convert natural-language questions into a single ${dialectName} SELECT statement. ` +
        `You are grounded in the live database schema below (tables, columns, and ${typeSource}). ` +
        "Reply with SQL only — no commentary, no markdown fences unless wrapping the SQL. " +
        "Use ONLY the tables and columns listed. Respect column types when writing literals and expressions " +
        "(INTEGER/REAL for numbers, TEXT for strings). Do not invent tables or columns. " +
        `Allowed tables: ${tableList}.\n\n` +
        `Schema (name + types):\n${schemaCompact}\n\n` +
        meaningBlock +
        "Money / spend rules: if orders.discount exists, treat it as currency off the line — " +
        "spend = SUM(quantity * unit_price - discount). Never multiply by (1 - discount). " +
        "When the question names a person, store, product, or other entity, JOIN to the table that holds that name " +
        "and filter on the name column (e.g. customers.name). Never invent or hard-code primary key IDs " +
        "for named entities. For partial names (first name only), use LIKE with wildcards " +
        "(e.g. customers.name LIKE '%James%'), not exact equality. Prefer returning identifying columns " +
        "(like name) alongside aggregates, and GROUP BY those identifiers when several rows may match. " +
        "If the question asks about a table or column that is not in the schema, reply with exactly: " +
        "REFUSED: unknown table or column (do not invent SQL). " +
        "Never emit INSERT, UPDATE, DELETE, DROP, ALTER, CREATE, PRAGMA, or multiple statements.",
    },
    {
      role: "user",
      content:
        `Live database schema detail (from ${schema.dbPath}):\n${schemaBlock}\n\n` +
        (meanings ? `${meanings}\n\n` : "") +
        `Question: ${question}\n\n` +
        "SQL (or REFUSED: … if the question is not answerable from this schema):",
    },
  ];
}

/** Extract FROM/JOIN table identifiers for schema checks. */
export function referencedTablesInSql(sql: string): string[] {
  const found = new Set<string>();
  for (const match of sql.matchAll(/\b(?:FROM|JOIN)\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?/gi)) {
    const name = match[1];
    if (name) found.add(name);
  }
  return [...found];
}

/**
 * Ensure generated SQL only touches tables that exist in the inspected schema.
 */
export function assertSqlMatchesSchema(sql: string, schema: SchemaSnapshot): void {
  const allowed = new Map(schema.tables.map((t) => [t.name.toLowerCase(), t.name]));
  const refs = referencedTablesInSql(sql);
  if (refs.length === 0 && /^\s*SELECT\b/i.test(sql) && !/\bFROM\b/i.test(sql)) {
    // SELECT 1 / constant query — no table refs
    return;
  }
  for (const ref of refs) {
    if (!allowed.has(ref.toLowerCase())) {
      throw new UserError(
        `Refusing SQL that references unknown table "${ref}". ` +
          `Allowed tables: ${[...allowed.values()].join(", ") || "(none)"}.`,
      );
    }
  }
}

export function isSqlRefusal(text: string): boolean {
  return /^\s*REFUSED\b/i.test(text.trim());
}

export function renderSchemaText(schema: SchemaSnapshot): string {
  if (schema.tables.length === 0) return `Database: ${schema.dbPath}\n(no tables)`;
  const lines = [`Database: ${schema.dbPath}`, ""];
  for (const table of schema.tables) {
    const colSummary = table.columns.map((c) => `${c.name}:${c.type || "?"}`).join(", ");
    lines.push(`${table.name} (${table.columns.length} columns)`);
    lines.push(`  ${colSummary}`);
  }
  return lines.join("\n");
}

/**
 * Deterministic NL→SQL for the shoe-company sample (and similar schemas).
 * Used when Ollama is unavailable or when tests inject no client.
 */
/**
 * Detect an explicit ask about a named table that is not in the schema.
 * Used by the demo mapper (and tests) so unknown tables are refused without Ollama.
 */
export function unknownTableInQuestion(question: string, schema: SchemaSnapshot): string | null {
  const allowed = new Set(schema.tables.map((t) => t.name.toLowerCase()));
  const aliases = new Set(allowed);
  for (const name of [...allowed]) {
    if (name.endsWith("s") && name.length > 1) aliases.add(name.slice(0, -1));
    else aliases.add(`${name}s`);
  }
  const stop = new Set([
    "there",
    "are",
    "is",
    "the",
    "a",
    "an",
    "me",
    "my",
    "our",
    "all",
    "rows",
    "records",
    "items",
    "data",
    "columns",
    "fields",
    "results",
    "many",
    "much",
  ]);
  const patterns = [
    /\b(?:from|into|join)\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?/gi,
    /\b([A-Za-z_][A-Za-z0-9_]*)\s+table\b/gi,
    /\b(?:how many|count(?: of)?|list(?: all)?|show(?: me)?(?: all)?)\s+([A-Za-z_][A-Za-z0-9_]*)\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of question.matchAll(pattern)) {
      const name = match[1];
      if (!name) continue;
      const lower = name.toLowerCase();
      if (stop.has(lower) || aliases.has(lower)) continue;
      return name;
    }
  }
  return null;
}

export function demoSqlMapper(question: string, schema: SchemaSnapshot): string {
  const unknown = unknownTableInQuestion(question, schema);
  if (unknown) {
    throw new UserError(
      `REFUSED: unknown table or column ("${unknown}" is not in the schema). ` +
        `Allowed tables: ${schema.tables.map((t) => t.name).join(", ") || "(none)"}.`,
    );
  }

  const q = question.toLowerCase();
  const names = new Set(schema.tables.map((t) => t.name.toLowerCase()));

  if (names.has("stores") && /\b(how many|count|number of)\b.*\bstores?\b|\bstores?\b.*\b(how many|count)\b/.test(q)) {
    return "SELECT COUNT(*) AS store_count FROM stores";
  }
  if (names.has("customers") && /\b(how many|count|number of)\b.*\bcustomers?\b|\bcustomers?\b.*\b(how many|count)\b/.test(q)) {
    return "SELECT COUNT(*) AS customer_count FROM customers";
  }
  if (names.has("products") && /\b(how many|count|number of)\b.*\bproducts?\b|\bproducts?\b.*\b(how many|count)\b/.test(q)) {
    return "SELECT COUNT(*) AS product_count FROM products";
  }
  if (names.has("orders") && /\b(how many|count|number of)\b.*\borders?\b|\borders?\b.*\b(how many|count)\b/.test(q)) {
    return "SELECT COUNT(*) AS order_count FROM orders";
  }
  if (names.has("products") && /\blist\b.*\bproducts?\b|\bproducts?\b.*\b(list|show|all)\b|\bshow (me )?(all )?products\b/.test(q)) {
    return "SELECT id, name, brand, category, price FROM products ORDER BY id LIMIT 25";
  }
  if (names.has("stores") && /\blist\b.*\bstores?\b|\bstores?\b.*\b(list|show|all)\b|\bshow (me )?(all )?stores\b/.test(q)) {
    return "SELECT id, name, city, channel FROM stores ORDER BY id";
  }
  if (names.has("customers") && /\blist\b.*\bcustomers?\b|\bcustomers?\b.*\b(list|show|all)\b|\bshow (me )?(all )?customers\b/.test(q)) {
    return "SELECT id, name, email, loyalty_tier FROM customers ORDER BY id LIMIT 25";
  }
  if (
    names.has("products") &&
    names.has("orders") &&
    /\b(top|best|most)\b.*\b(sold|selling|popular)\b|\bpopular products?\b/.test(q)
  ) {
    return (
      "SELECT p.name, p.brand, SUM(o.quantity) AS units_sold " +
      "FROM orders o JOIN products p ON p.id = o.product_id " +
      "GROUP BY p.id ORDER BY units_sold DESC LIMIT 10"
    );
  }
  if (names.has("orders") && /\brevenue|sales total|total sales\b/.test(q)) {
    return "SELECT ROUND(SUM(quantity * unit_price - discount), 2) AS revenue FROM orders";
  }

  // Fallback: list tables if nothing matched
  if (names.has("stores")) {
    return "SELECT id, name, city, channel FROM stores ORDER BY id LIMIT 10";
  }
  const first = schema.tables[0];
  if (!first) throw new UserError("That database has no tables to query.");
  const cols = first.columns.slice(0, 5).map((c) => c.name).join(", ");
  return `SELECT ${cols || "*"} FROM ${first.name} LIMIT 10`;
}

function extractSqlFromModel(text: string): string {
  const fenced = text.match(/```(?:sql)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? text).trim();
  const selectMatch = candidate.match(/\b((?:WITH\b[\s\S]*?\bSELECT|SELECT)\b[\s\S]*)/i);
  return (selectMatch?.[1] ?? candidate).trim().replace(/;+\s*$/, "");
}

async function generateSqlWithOllama(
  question: string,
  schema: SchemaSnapshot,
  client: OllamaClient,
  chatModel: string,
): Promise<string> {
  await client.ensureModels([chatModel]);
  const messages = buildTextToSqlMessages(question, schema);
  const raw = await client.chat(chatModel, messages);
  if (isSqlRefusal(raw)) {
    throw new UserError(raw.trim().split("\n")[0] || "REFUSED: unknown table or column");
  }
  return extractSqlFromModel(raw);
}

function finalizeGeneratedSql(sql: string, schema: SchemaSnapshot): string {
  if (isSqlRefusal(sql)) {
    throw new UserError(sql.trim().split("\n")[0] || "REFUSED: unknown table or column");
  }
  const safeSql = assertReadOnlySql(sql);
  assertSqlMatchesSchema(safeSql, schema);
  return safeSql;
}

export function executeReadOnlyQuery(dbPath: string, sql: string): {
  columns: string[];
  rows: Record<string, unknown>[];
} {
  const safe = assertReadOnlySql(sql);
  const db = openReadonlyDb(dbPath);
  try {
    const stmt = db.prepare(safe);
    const rawRows = stmt.all() as Record<string, unknown>[];
    const columns = rawRows.length > 0 ? Object.keys(rawRows[0]!) : [];
    return { columns, rows: rawRows };
  } catch (err) {
    if (err instanceof UserError) throw err;
    const message = err instanceof Error ? err.message : "Query failed.";
    throw new UserError(`SQL failed: ${message}`);
  } finally {
    db.close();
  }
}

export function summarizeRows(columns: string[], rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "No rows matched.";
  if (rows.length === 1 && columns.length === 1) {
    const key = columns[0]!;
    return `Result: ${String(rows[0]![key])}`;
  }
  const preview = rows.slice(0, 5).map((row) =>
    columns.map((col) => `${col}=${String(row[col])}`).join(", "),
  );
  const more = rows.length > 5 ? `\n…and ${rows.length - 5} more row(s).` : "";
  return `${rows.length} row(s):\n${preview.join("\n")}${more}`;
}

export async function resolveSqlitePath(options: { cwd?: string; dbPath?: string }): Promise<string> {
  if (options.dbPath?.trim()) return path.resolve(options.dbPath.trim());
  if (!options.cwd) {
    throw new UserError("Pass a database path, or a workspace folder that has SQLite on the plan.");
  }
  const workspace = await loadWorkspace(options.cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one, or pass an explicit database path.");
  const fromPlan = sqliteDatabasePath(workspace);
  if (!fromPlan) {
    throw new UserError(
      "No SQLite database path on this plan. Add a SQLite connector in setup, or pass a .db path.",
    );
  }
  return path.isAbsolute(fromPlan) ? fromPlan : path.resolve(options.cwd, fromPlan);
}

/**
 * Natural language → validated SELECT → rows.
 * Prefers Ollama when available; falls back to the shoe-company demo mapper.
 */
export async function askWithSql(options: AskWithSqlOptions): Promise<SqlAskResult> {
  const notify = options.onProgress ?? (() => undefined);
  const question = options.question.trim();
  if (!question) throw new UserError("Type a question first.");

  notify("Resolving database");
  const providedSchema = options.schema;
  const executeQuery = options.executeQuery;
  const dbPath = providedSchema ? providedSchema.dbPath : await resolveSqlitePath(options);

  notify("Reading schema");
  const schema = providedSchema ?? inspectSchema(dbPath);

  let rawSql: string;
  if (options.generateSql) {
    notify("Generating SQL");
    rawSql = await options.generateSql(question, schema);
  } else {
    const client = options.client ?? new OllamaClient();
    const chatModel = options.chatModel ?? DEFAULT_SQL_CHAT_MODEL;
    try {
      notify("Checking Ollama");
      rawSql = await generateSqlWithOllama(question, schema, client, chatModel);
    } catch (err) {
      if (err instanceof UserError && isSqlRefusal(err.message)) throw err;
      notify("Using demo SQL mapper");
      rawSql = demoSqlMapper(question, schema);
    }
  }

  const safeSql = finalizeGeneratedSql(rawSql, schema);
  notify("Running query");
  const { columns, rows } = executeQuery
    ? await executeQuery(safeSql)
    : executeReadOnlyQuery(dbPath, safeSql);
  const answer = summarizeRows(columns, rows);
  return { sql: safeSql, columns, rows, answer };
}

export function renderSqlAskResult(result: SqlAskResult): string {
  const lines = [`SQL: ${result.sql}`, ""];
  if (result.rows.length === 0) {
    lines.push("(no rows)");
    return lines.join("\n");
  }
  lines.push(result.columns.join("\t"));
  for (const row of result.rows.slice(0, 50)) {
    lines.push(result.columns.map((col) => String(row[col] ?? "")).join("\t"));
  }
  if (result.rows.length > 50) {
    lines.push(`… ${result.rows.length - 50} more row(s)`);
  }
  return lines.join("\n");
}
