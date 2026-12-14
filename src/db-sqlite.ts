import { DatabaseSync } from "node:sqlite";
import { UserError } from "./errors.js";
import type { DbCollection, StructuredDbConnector } from "./db-connector.js";

export function createSqliteConnector(config: { filePath: string }): StructuredDbConnector {
  return {
    kind: "sqlite",
    label: "SQLite",
    describe() {
      return {
        kind: "sqlite",
        label: "SQLite",
        target: config.filePath,
        authMode: "none",
      };
    },
    async ping() {
      const db = openReadonly(config.filePath);
      try {
        db.prepare("select 1 as ok").get();
      } finally {
        db.close();
      }
    },
    async listCollections() {
      const db = openReadonly(config.filePath);
      try {
        const tables = db
          .prepare(
            `SELECT name FROM sqlite_master
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             ORDER BY name`,
          )
          .all() as Array<{ name: string }>;
        const collections: DbCollection[] = [];
        for (const table of tables) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table.name)) continue;
          const cols = db.prepare(`PRAGMA table_info("${table.name}")`).all() as Array<{
            name: string;
            type: string;
          }>;
          collections.push({
            name: table.name,
            columns: cols.map((col) => ({ name: col.name, type: col.type || "ANY" })),
          });
        }
        return collections;
      } finally {
        db.close();
      }
    },
  };
}

function openReadonly(filePath: string): DatabaseSync {
  try {
    return new DatabaseSync(filePath, { readOnly: true });
  } catch {
    throw new UserError(`Could not open ${filePath}. Check the path and that it is a SQLite file.`);
  }
}
