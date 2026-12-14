import type { DbCollection, DbFetch, StructuredDbConnector, StructuredDbDeps } from "./db-connector.js";
import { UserError } from "./errors.js";
import { googleAccessToken, type ServiceAccount } from "./google-service-account.js";

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

export type SheetsConfig = {
  spreadsheetId: string;
  serviceAccount: ServiceAccount;
};

export function spreadsheetIdFrom(value: string): string {
  const trimmed = value.trim();
  const fromUrl = trimmed.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (fromUrl?.[1]) return fromUrl[1];
  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) return trimmed;
  throw new UserError("Paste the Google Sheets link, or the spreadsheet id from that link.");
}

export function createSheetsConnector(config: SheetsConfig, deps: StructuredDbDeps = {}): StructuredDbConnector {
  const fetchImpl: DbFetch = deps.fetch ?? (globalThis.fetch as unknown as DbFetch);
  const spreadsheetId = spreadsheetIdFrom(config.spreadsheetId);
  const refused = `Google Sheets refused the key. Share the spreadsheet with ${config.serviceAccount.client_email}.`;
  let cached: { token: string; exp: number } | null = null;

  async function accessToken(): Promise<string> {
    const now = Math.floor((deps.now ?? (() => new Date()))().getTime() / 1000);
    if (cached && cached.exp > now + 60) return cached.token;
    const issued = await googleAccessToken(
      config.serviceAccount,
      SHEETS_SCOPE,
      { fetch: fetchImpl, now: deps.now },
      refused,
    );
    cached = { token: issued.token, exp: now + issued.expiresIn };
    return issued.token;
  }

  async function authorized(url: string): Promise<unknown> {
    const token = await accessToken();
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    if (response.status === 401 || response.status === 403) throw new UserError(refused);
    if (!response.ok) throw new UserError("Could not reach Google Sheets. Check the link and the network.");
    return response.json();
  }

  return {
    kind: "sheets",
    label: "Google Sheets",
    describe() {
      return {
        kind: "sheets",
        label: "Google Sheets",
        target: `spreadsheets/${spreadsheetId}`,
        authMode: "serviceAccount",
      };
    },
    async ping() {
      await authorized(metadataUrl(spreadsheetId));
    },
    async listCollections() {
      const meta = (await authorized(metadataUrl(spreadsheetId))) as {
        sheets?: Array<{ properties?: { title?: string } }>;
      };
      const titles = (meta.sheets ?? [])
        .map((sheet) => sheet.properties?.title)
        .filter((title): title is string => Boolean(title));
      if (titles.length === 0) return [];
      const params = new URLSearchParams();
      for (const title of titles) params.append("ranges", headerRange(title));
      const body = (await authorized(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params}`,
      )) as { valueRanges?: Array<{ values?: unknown[][] }> };
      const ranges = body.valueRanges ?? [];
      const collections: DbCollection[] = titles.map((title, index) => ({
        name: title,
        columns: headerCells(ranges[index]?.values?.[0]).map((name) => ({ name, type: "text" })),
      }));
      return collections;
    },
  };
}

function metadataUrl(spreadsheetId: string): string {
  return `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`;
}

function headerRange(title: string): string {
  return `'${title.replace(/'/g, "''")}'!1:1`;
}

function headerCells(row: unknown[] | undefined): string[] {
  if (!row) return [];
  const names: string[] = [];
  for (const cell of row) {
    if (typeof cell === "string" && cell.trim()) names.push(cell.trim());
    else if (typeof cell === "number" && Number.isFinite(cell)) names.push(String(cell));
  }
  return names;
}
