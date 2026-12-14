import { publicDatabaseTarget } from "./db-connector.js";
import { activeStructuredConnector, findDatabaseProvider, loadDashboardSchema } from "./db-config.js";
import { UserError } from "./errors.js";
import { loadWorkspace } from "./store.js";
import {
  askWithSql,
  assertReadOnlySql,
  executeReadOnlyQuery,
  inspectSchema,
  resolveSqlitePath,
  type SqlGenerator,
  type SqlQueryResult,
  type SchemaSnapshot,
} from "./text-to-sql.js";
import { runRawSql } from "./raw-sql.js";

const SQL_PROVIDERS = new Set(["sqlite", "postgres", "mysql"]);

export type ActiveSqlSearch = {
  providerId: string;
  label: string;
  target: string;
  dialect: "sqlite" | "postgres" | "mysql";
  inspect: () => Promise<SchemaSnapshot>;
  query: (sql: string) => Promise<SqlQueryResult>;
};

/**
 * The structured source Ask database and Run SELECT search.
 * SQLite, PostgreSQL, and MySQL run SQL. Other saved sources are refused here.
 */
export async function resolveActiveSqlSearch(cwd: string): Promise<ActiveSqlSearch> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  const connector = activeStructuredConnector(workspace);
  if (!connector || connector.status !== "ready") {
    throw new UserError("No structured database is saved. Choose one in the database workspace.");
  }
  const label = findDatabaseProvider(connector.providerId)?.label ?? connector.providerId;
  if (!SQL_PROVIDERS.has(connector.providerId)) {
    throw new UserError(
      `${label} is saved, but Ask database and Run SELECT search SQLite, PostgreSQL, or MySQL. Save one of those to change what SQL searches.`,
    );
  }
  if (connector.providerId === "sqlite") {
    const dbPath = await resolveSqlitePath({ cwd });
    return {
      providerId: "sqlite",
      label,
      target: dbPath,
      dialect: "sqlite",
      inspect: async () => inspectSchema(dbPath),
      query: async (sql) => executeReadOnlyQuery(dbPath, sql),
    };
  }
  const connectionString = connector.fields.connectionString?.trim() ?? "";
  if (!connectionString) throw new UserError("No database URL is on file.");
  const dialect = connector.providerId === "mysql" ? "mysql" : "postgres";
  const engineLabel = dialect === "mysql" ? "MySQL" : "PostgreSQL";
  return {
    providerId: connector.providerId,
    label,
    target: publicDatabaseTarget(connectionString),
    dialect,
    inspect: async () => {
      const schema = await loadDashboardSchema(cwd);
      return { ...schema, dialect };
    },
    query: (sql) => queryRemoteSelect(dialect, connectionString, sql, engineLabel),
  };
}

export async function askActiveStructured(options: {
  cwd: string;
  question: string;
  generateSql?: SqlGenerator;
}): Promise<Awaited<ReturnType<typeof askWithSql>>> {
  const search = await resolveActiveSqlSearch(options.cwd);
  const schema = await search.inspect();
  return askWithSql({
    cwd: options.cwd,
    question: options.question,
    schema: { ...schema, dialect: search.dialect },
    executeQuery: (sql) => search.query(sql),
    generateSql: options.generateSql,
  });
}

export async function runActiveStructured(options: { cwd: string; sql: string }) {
  const search = await resolveActiveSqlSearch(options.cwd);
  return runRawSql({
    cwd: options.cwd,
    sql: options.sql,
    executeQuery: (sql) => search.query(sql),
  });
}

async function queryRemoteSelect(
  dialect: "postgres" | "mysql",
  connectionString: string,
  sql: string,
  engineLabel: string,
): Promise<SqlQueryResult> {
  const safe = assertReadOnlySql(sql);
  try {
    if (dialect === "postgres") return await queryPostgres(connectionString, safe);
    return await queryMysql(connectionString, safe);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError(`SQL failed on ${engineLabel}. Check the statement and that the database is reachable.`);
  }
}

async function queryPostgres(connectionString: string, sql: string): Promise<SqlQueryResult> {
  const pg = await import("pg");
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 8_000,
    ssl:
      connectionString.includes("sslmode=require") || /supabase/i.test(connectionString)
        ? { rejectUnauthorized: false }
        : undefined,
  });
  try {
    await client.connect();
    const result = await client.query(sql);
    const rows = result.rows as Record<string, unknown>[];
    const columns = result.fields.map((field) => field.name);
    return { columns: columns.length > 0 ? columns : rows[0] ? Object.keys(rows[0]) : [], rows };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function queryMysql(connectionString: string, sql: string): Promise<SqlQueryResult> {
  const mysql = await import("mysql2/promise");
  const connection = await mysql.createConnection(connectionString);
  try {
    const [rows, fields] = await connection.query(sql);
    const records = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    const columns = Array.isArray(fields)
      ? fields.map((field) => ("name" in field && typeof field.name === "string" ? field.name : "")).filter(Boolean)
      : [];
    return { columns: columns.length > 0 ? columns : records[0] ? Object.keys(records[0]) : [], rows: records };
  } finally {
    await connection.end().catch(() => undefined);
  }
}
