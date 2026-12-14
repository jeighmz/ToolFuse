import { UserError } from "./errors.js";
import { groupByTable, publicDatabaseTarget, type StructuredDbConnector } from "./db-connector.js";
import type { SqlQuery } from "./db-postgres.js";

const COLUMNS_SQL = `
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = DATABASE()
ORDER BY table_name, ordinal_position
`.trim();

export function createMysqlConnector(
  config: { connectionString: string },
  deps: { query?: SqlQuery } = {},
): StructuredDbConnector {
  async function query(sql: string): Promise<readonly Record<string, unknown>[]> {
    if (deps.query) return deps.query(sql);
    const mysql = await import("mysql2/promise");
    const connection = await mysql.createConnection(config.connectionString);
    try {
      const [rows] = await connection.query(sql);
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    } catch {
      throw new UserError("MySQL refused the connection. Check the URL and password.");
    } finally {
      await connection.end().catch(() => undefined);
    }
  }

  return {
    kind: "mysql",
    label: "MySQL",
    describe() {
      return {
        kind: "mysql",
        label: "MySQL",
        target: publicDatabaseTarget(config.connectionString),
        authMode: "connectionString",
      };
    },
    async ping() {
      await query("select 1 as ok");
    },
    async listCollections() {
      return groupByTable(await query(COLUMNS_SQL), "table_name", "column_name", "data_type");
    },
  };
}
