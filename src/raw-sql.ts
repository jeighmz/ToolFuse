import { UserError } from "./errors.js";
import {
  assertReadOnlySql,
  executeReadOnlyQuery,
  resolveSqlitePath,
  type SqlExecutor,
} from "./text-to-sql.js";

export type RawSqlResult = {
  sql: string;
  columns: string[];
  rows: Record<string, unknown>[];
};

/**
 * Run a user-supplied SQL statement against the workspace SQLite database.
 * Separate from text-to-SQL (no NL→SQL) and from RAG. SELECT / WITH…SELECT only.
 */
export async function runRawSql(options: {
  cwd?: string;
  dbPath?: string;
  sql: string;
  /** Run against the saved structured source instead of the SQLite file. */
  executeQuery?: SqlExecutor;
}): Promise<RawSqlResult> {
  const sql = options.sql.trim();
  if (!sql) throw new UserError("Type a SQL statement first.");

  // Reject non-SELECT before opening the DB so write attempts fail fast.
  const safeSql = assertReadOnlySql(sql);
  if (options.executeQuery) {
    const { columns, rows } = await options.executeQuery(safeSql);
    return { sql: safeSql, columns, rows };
  }
  const dbPath = await resolveSqlitePath(options);
  const { columns, rows } = executeReadOnlyQuery(dbPath, safeSql);
  return { sql: safeSql, columns, rows };
}
