import { UserError } from "./errors.js";
import { groupByTable, publicDatabaseTarget, type StructuredDbConnector } from "./db-connector.js";

export type SqlQuery = (sql: string) => Promise<readonly Record<string, unknown>[]>;

const COLUMNS_SQL = `
SELECT table_schema, table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name, ordinal_position
`.trim();

export function createPostgresConnector(
  config: { connectionString: string; label?: string },
  deps: { query?: SqlQuery } = {},
): StructuredDbConnector {
  const label = config.label ?? "PostgreSQL";

  async function query(sql: string): Promise<readonly Record<string, unknown>[]> {
    if (deps.query) return deps.query(sql);
    return withPg(config.connectionString, async (client) => {
      const result = await client.query(sql);
      return result.rows as Record<string, unknown>[];
    });
  }

  return {
    kind: "postgres",
    label,
    describe() {
      return {
        kind: "postgres",
        label,
        target: publicDatabaseTarget(config.connectionString),
        authMode: "connectionString",
      };
    },
    async ping() {
      await query("select 1 as ok");
    },
    async listCollections() {
      return groupByTable(await query(COLUMNS_SQL), "table_name", "column_name", "data_type", "table_schema");
    },
  };
}

async function withPg<T>(
  connectionString: string,
  fn: (client: import("pg").Client) => Promise<T>,
): Promise<T> {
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
    return await fn(client);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError("PostgreSQL refused the connection. Check the URL, password, and that the database is reachable.");
  } finally {
    await client.end().catch(() => undefined);
  }
}
