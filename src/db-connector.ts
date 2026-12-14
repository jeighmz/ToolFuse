/**
 * Structured-data connectors. SQLite is the local baseline.
 * PostgreSQL, MySQL, MongoDB, Azure Cosmos DB, and Google Cloud Firestore
 * are the hosted databases. Excel and Google Sheets are the spreadsheet sources.
 */

export type StructuredDbKind =
  | "sqlite"
  | "postgres"
  | "mysql"
  | "mongodb"
  | "cosmos"
  | "firestore"
  | "excel"
  | "sheets";

export type DbAuthMode = "none" | "connectionString" | "accountKey" | "serviceAccount";

/** Safe to print. Never includes a password, key, or service-account JSON. */
export type DbPublicInfo = {
  kind: StructuredDbKind;
  label: string;
  target: string;
  authMode: DbAuthMode;
};

export type DbColumn = {
  name: string;
  type: string;
};

export type DbCollection = {
  name: string;
  columns: DbColumn[];
};

export type StructuredDbConnector = {
  readonly kind: StructuredDbKind;
  readonly label: string;
  describe(): DbPublicInfo;
  ping(): Promise<void>;
  listCollections(): Promise<DbCollection[]>;
};

export type DbResponse = {
  status: number;
  ok: boolean;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

export type DbFetch = (url: string, init?: RequestInit) => Promise<DbResponse>;

export type StructuredDbDeps = {
  fetch?: DbFetch;
  readFile?: (path: string) => Promise<string>;
  now?: () => Date;
};

export function publicDatabaseTarget(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    const port = url.port ? `:${url.port}` : "";
    const db = url.pathname === "/" ? "" : url.pathname;
    return `${url.hostname}${port}${db}`;
  } catch {
    return "database";
  }
}

export function groupByTable(
  rows: readonly Record<string, unknown>[],
  tableKey: string,
  columnKey: string,
  typeKey: string,
  schemaKey?: string,
): DbCollection[] {
  const tables = new Map<string, DbCollection>();
  for (const row of rows) {
    const table = stringCell(row[tableKey]);
    const column = stringCell(row[columnKey]);
    if (!table || !column) continue;
    const schema = schemaKey ? stringCell(row[schemaKey]) : "";
    const name = schema && schema !== "public" ? `${schema}.${table}` : table;
    let entry = tables.get(name);
    if (!entry) {
      entry = { name, columns: [] };
      tables.set(name, entry);
    }
    entry.columns.push({ name: column, type: stringCell(row[typeKey]) || "unknown" });
  }
  return [...tables.values()];
}

function stringCell(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}
