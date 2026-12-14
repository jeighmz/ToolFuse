import path from "node:path";
import { createCosmosConnector } from "./db-cosmos.js";
import { publicDatabaseTarget, type DbAuthMode, type DbCollection, type DbPublicInfo } from "./db-connector.js";
import { createExcelConnector } from "./db-excel.js";
import { createFirestoreConnector } from "./db-firestore.js";
import { createMongodbConnector } from "./db-mongodb.js";
import { createMysqlConnector } from "./db-mysql.js";
import { createPostgresConnector } from "./db-postgres.js";
import { openStructuredDatabase } from "./db-registry.js";
import { createSheetsConnector } from "./db-sheets.js";
import { createSqliteConnector } from "./db-sqlite.js";
import { UserError } from "./errors.js";
import { loadWorkspace, saveWorkspace } from "./store.js";
import { inspectSchema, type SchemaSnapshot } from "./text-to-sql.js";
import type { ConnectorState, Workspace } from "./types.js";

export type DatabaseFieldSpec = {
  id: string;
  label: string;
  secret: boolean;
  placeholder: string;
};

export type DatabaseProviderSpec = {
  id: string;
  label: string;
  fields: readonly DatabaseFieldSpec[];
};

/** Structured sources the database workspace can save onto the plan. */
export const DATABASE_FORM_PROVIDERS: readonly DatabaseProviderSpec[] = [
  {
    id: "sqlite",
    label: "SQLite",
    fields: [{ id: "filePath", label: "Database file", secret: false, placeholder: "samples/shoe-company/shoe-company.db" }],
  },
  {
    id: "postgres",
    label: "PostgreSQL",
    fields: [{ id: "connectionString", label: "Database URL", secret: true, placeholder: "Database URL from your host" }],
  },
  {
    id: "mysql",
    label: "MySQL",
    fields: [{ id: "connectionString", label: "Database URL", secret: true, placeholder: "MySQL URL from your host" }],
  },
  {
    id: "mongodb",
    label: "MongoDB",
    fields: [{ id: "connectionString", label: "Database URL", secret: true, placeholder: "MongoDB Atlas connection string" }],
  },
  {
    id: "cosmos",
    label: "Azure Cosmos DB",
    fields: [
      { id: "endpoint", label: "Account URI", secret: false, placeholder: "https://account.documents.azure.com" },
      { id: "accountKey", label: "Primary key", secret: true, placeholder: "Primary key" },
    ],
  },
  {
    id: "firestore",
    label: "Google Cloud Firestore",
    fields: [
      { id: "projectId", label: "Project id", secret: false, placeholder: "my-shop-123" },
      { id: "serviceAccountPath", label: "Service account file", secret: false, placeholder: "./secrets/firestore-admin.json" },
    ],
  },
  {
    id: "excel",
    label: "Excel",
    fields: [{ id: "filePath", label: "Workbook file", secret: false, placeholder: "./books/orders.xlsx" }],
  },
  {
    id: "sheets",
    label: "Google Sheets",
    fields: [
      { id: "spreadsheetId", label: "Spreadsheet link or id", secret: false, placeholder: "https://docs.google.com/spreadsheets/d/…" },
      { id: "serviceAccountPath", label: "Service account file", secret: false, placeholder: "./secrets/sheets-reader.json" },
    ],
  },
];

const DATABASE_PROVIDER_IDS = new Set(DATABASE_FORM_PROVIDERS.map((provider) => provider.id));

export type DatabasePublicView = DbPublicInfo & { providerId: string };

export type DatabaseConnectInput = {
  providerId?: string;
  fields?: Record<string, unknown>;
};

export function findDatabaseProvider(id: string): DatabaseProviderSpec | undefined {
  return DATABASE_FORM_PROVIDERS.find((provider) => provider.id === id);
}

export function activeStructuredConnector(workspace: Workspace): ConnectorState | null {
  const ready = workspace.connectors.find(
    (connector) => DATABASE_PROVIDER_IDS.has(connector.providerId) && connector.status === "ready",
  );
  if (ready) return ready;
  return workspace.connectors.find((connector) => DATABASE_PROVIDER_IDS.has(connector.providerId)) ?? null;
}

/** Safe summary for the dashboard. Does not open a connection or read a key file. */
export function describeConfiguredDatabase(connector: ConnectorState | null): DatabasePublicView {
  if (!connector || !DATABASE_PROVIDER_IDS.has(connector.providerId)) {
    return {
      providerId: "",
      kind: "sqlite",
      label: "None",
      target: "No structured database on this plan",
      authMode: "none",
    };
  }
  const spec = findDatabaseProvider(connector.providerId);
  const label = spec?.label ?? connector.providerId;
  try {
    const info = describeFields(connector.providerId, connector.fields);
    return { providerId: connector.providerId, ...info, label };
  } catch {
    return {
      providerId: connector.providerId,
      kind: "sqlite",
      label,
      target: "Configuration is incomplete",
      authMode: "none",
    };
  }
}

export type DatabaseConnectResult = {
  database: DatabasePublicView;
  schema: SchemaSnapshot;
};

export async function saveStructuredDatabase(cwd: string, input: DatabaseConnectInput): Promise<DatabaseConnectResult> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  const providerId = input.providerId?.trim() ?? "";
  const spec = findDatabaseProvider(providerId);
  if (!spec) throw new UserError("Choose a database type first.");
  const fields = collectFields(spec, input.fields ?? {});
  const db = await openStructuredDatabase(providerId, fields);
  await db.ping();
  const info = db.describe();
  const next: Workspace = {
    ...workspace,
    updatedAt: new Date().toISOString(),
    connectors: [
      ...workspace.connectors.filter((connector) => !DATABASE_PROVIDER_IDS.has(connector.providerId)),
      { providerId, status: "ready", fields, formatOk: true },
    ],
  };
  await saveWorkspace(cwd, next);
  const schema = await loadDashboardSchema(cwd);
  return { database: { providerId, ...info }, schema };
}

/** Schema overview for the query workspace (SQLite tables or collection layout). */
export async function loadDashboardSchema(cwd: string): Promise<SchemaSnapshot> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  const connector = activeStructuredConnector(workspace);
  if (!connector || connector.status !== "ready") {
    return { dbPath: describeConfiguredDatabase(connector).target, tables: [] };
  }
  if (connector.providerId === "sqlite" || connector.providerId === "excel") {
    const filePath = connector.fields.filePath?.trim();
    if (!filePath) return { dbPath: "No file path on file", tables: [] };
    const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
    if (connector.providerId === "sqlite") {
      try {
        return inspectSchema(resolved);
      } catch {
        return { dbPath: resolved, tables: [] };
      }
    }
    try {
      const db = await openStructuredDatabase(connector.providerId, connector.fields);
      const collections = await db.listCollections();
      const info = db.describe();
      return schemaFromCollections(info.target, collections);
    } catch {
      return { dbPath: resolved, tables: [] };
    }
  }
  try {
    const db = await openStructuredDatabase(connector.providerId, connector.fields);
    const collections = await db.listCollections();
    const info = db.describe();
    return schemaFromCollections(info.target, collections);
  } catch {
    return { dbPath: describeConfiguredDatabase(connector).target, tables: [] };
  }
}

function schemaFromCollections(dbPath: string, collections: readonly DbCollection[]): SchemaSnapshot {
  return {
    dbPath,
    tables: collections.map((collection) => ({
      name: collection.name,
      columns: collection.columns.map((column) => ({
        name: column.name,
        type: column.type || "unknown",
        notnull: false,
        pk: false,
      })),
    })),
  };
}

function collectFields(spec: DatabaseProviderSpec, raw: Record<string, unknown>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const field of spec.fields) {
    const rawValue = raw[field.id];
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (!value) throw new UserError(`${field.label} is required.`);
    fields[field.id] = value;
  }
  return fields;
}

function describeFields(providerId: string, fields: Record<string, string>): DbPublicInfo {
  switch (providerId) {
    case "sqlite":
      return createSqliteConnector({ filePath: fields.filePath ?? "" }).describe();
    case "postgres":
      return createPostgresConnector({ connectionString: fields.connectionString ?? "" }).describe();
    case "mysql":
      return createMysqlConnector({ connectionString: fields.connectionString ?? "" }).describe();
    case "mongodb":
      return createMongodbConnector({ connectionString: fields.connectionString ?? "" }).describe();
    case "cosmos":
      return createCosmosConnector({
        endpoint: fields.endpoint ?? "",
        accountKey: fields.accountKey || "unused",
      }).describe();
    case "firestore":
      return createFirestoreConnector({
        projectId: fields.projectId || "unset",
        serviceAccount: {
          client_email: "unset@local",
          private_key: "unused",
          project_id: fields.projectId || "unset",
        },
      }).describe();
    case "excel":
      return createExcelConnector({ filePath: fields.filePath ?? "" }).describe();
    case "sheets":
      return createSheetsConnector({
        spreadsheetId: fields.spreadsheetId || "unset-spreadsheet-id-placeholder",
        serviceAccount: {
          client_email: "unset@local",
          private_key: "unused",
          project_id: "unset",
        },
      }).describe();
    default:
      return {
        kind: "sqlite",
        label: providerId,
        target: publicDatabaseTarget(fields.connectionString ?? ""),
        authMode: "connectionString" satisfies DbAuthMode,
      };
  }
}
