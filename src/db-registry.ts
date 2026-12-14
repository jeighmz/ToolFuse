import { readFile } from "node:fs/promises";
import { createCosmosConnector } from "./db-cosmos.js";
import type { StructuredDbConnector, StructuredDbDeps } from "./db-connector.js";
import { createExcelConnector } from "./db-excel.js";
import { createFirestoreConnector } from "./db-firestore.js";
import { createMongodbConnector } from "./db-mongodb.js";
import { createMysqlConnector } from "./db-mysql.js";
import { createPostgresConnector } from "./db-postgres.js";
import { createSheetsConnector, spreadsheetIdFrom } from "./db-sheets.js";
import { createSqliteConnector } from "./db-sqlite.js";
import { parseServiceAccount } from "./google-service-account.js";
import { UserError } from "./errors.js";

/**
 * Open the structured database on a workspace connector.
 * Supabase is Postgres and uses that connector.
 */
export async function openStructuredDatabase(
  providerId: string,
  fields: Record<string, string>,
  deps: StructuredDbDeps = {},
): Promise<StructuredDbConnector> {
  switch (providerId) {
    case "postgres":
      return createPostgresConnector({ connectionString: required(fields, "connectionString", "No database URL is on file.") });
    case "supabase":
      return createPostgresConnector({
        connectionString: required(fields, "connectionString", "No database URL is on file."),
        label: "Supabase",
      });
    case "mysql":
      return createMysqlConnector({ connectionString: required(fields, "connectionString", "No database URL is on file.") });
    case "mongodb":
      return createMongodbConnector({ connectionString: required(fields, "connectionString", "No database URL is on file.") });
    case "sqlite":
      return createSqliteConnector({ filePath: required(fields, "filePath", "No SQLite file path is on file.") });
    case "cosmos":
      return createCosmosConnector(
        {
          endpoint: required(fields, "endpoint", "Cosmos DB needs the account URI and the primary key."),
          accountKey: required(fields, "accountKey", "Cosmos DB needs the account URI and the primary key."),
        },
        deps,
      );
    case "firestore": {
      const projectId = required(fields, "projectId", "Firestore needs a project id and a service account file.");
      const serviceAccountPath = required(fields, "serviceAccountPath", "Firestore needs a project id and a service account file.");
      const raw = await readAccountFile(serviceAccountPath, deps.readFile);
      const account = parseServiceAccount(raw);
      if (account.project_id !== projectId) {
        throw new UserError(`That key is for project ${account.project_id}, not ${projectId}.`);
      }
      return createFirestoreConnector(
        {
          projectId,
          serviceAccount: account,
          ...(fields.databaseId ? { databaseId: fields.databaseId } : {}),
        },
        deps,
      );
    }
    case "excel":
      return createExcelConnector({ filePath: required(fields, "filePath", "No Excel file path is on file.") });
    case "sheets": {
      const spreadsheetId = spreadsheetIdFrom(
        required(fields, "spreadsheetId", "Google Sheets needs the spreadsheet link and a service account file."),
      );
      const serviceAccountPath = required(
        fields,
        "serviceAccountPath",
        "Google Sheets needs the spreadsheet link and a service account file.",
      );
      const raw = await readAccountFile(serviceAccountPath, deps.readFile);
      return createSheetsConnector({ spreadsheetId, serviceAccount: parseServiceAccount(raw) }, deps);
    }
    default:
      throw new UserError(`No structured database connector for ${providerId}.`);
  }
}

function required(fields: Record<string, string>, key: string, message: string): string {
  const value = fields[key]?.trim();
  if (!value) throw new UserError(message);
  return value;
}

async function readAccountFile(filePath: string, read: StructuredDbDeps["readFile"]): Promise<string> {
  try {
    return await (read ?? ((p: string) => readFile(p, "utf8")))(filePath);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError("Could not read that service account file. Check the path.");
  }
}
