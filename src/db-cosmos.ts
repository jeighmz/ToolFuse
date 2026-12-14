import { createHmac } from "node:crypto";
import { UserError } from "./errors.js";
import type { DbCollection, DbFetch, StructuredDbConnector, StructuredDbDeps } from "./db-connector.js";

const API_VERSION = "2018-12-31";

export type CosmosConfig = {
  endpoint: string;
  accountKey: string;
};

export function createCosmosConnector(
  config: CosmosConfig,
  deps: StructuredDbDeps = {},
): StructuredDbConnector {
  const fetchImpl: DbFetch = deps.fetch ?? (globalThis.fetch as unknown as DbFetch);
  const base = cosmosOrigin(config.endpoint);

  async function cosmosGet(resourcePath: string, resourceType: string, resourceLink: string): Promise<unknown> {
    const date = (deps.now ?? (() => new Date()))().toUTCString();
    const response = await fetchImpl(`${base}${resourcePath}`, {
      method: "GET",
      headers: {
        authorization: cosmosAuthorization("GET", resourceType, resourceLink, date, config.accountKey),
        "x-ms-date": date,
        "x-ms-version": API_VERSION,
        accept: "application/json",
      },
    });
    if (response.status === 401 || response.status === 403) {
      throw new UserError("Cosmos DB refused the key. Check the account URI and the primary key.");
    }
    if (!response.ok) {
      throw new UserError("Cosmos DB refused the connection. Check the URI, the key, and the firewall.");
    }
    return response.json();
  }

  return {
    kind: "cosmos",
    label: "Azure Cosmos DB",
    describe() {
      return {
        kind: "cosmos",
        label: "Azure Cosmos DB",
        target: base,
        authMode: "accountKey",
      };
    },
    async ping() {
      await cosmosGet("/dbs", "dbs", "");
    },
    async listCollections() {
      const listed = await cosmosGet("/dbs", "dbs", "");
      const databases = readIds(listed, "Databases");
      const collections: DbCollection[] = [];
      for (const databaseId of databases) {
        const body = await cosmosGet(`/dbs/${encodeURIComponent(databaseId)}/colls`, "colls", `dbs/${databaseId}`);
        for (const collectionId of readIds(body, "DocumentCollections")) {
          collections.push({ name: `${databaseId}/${collectionId}`, columns: [] });
        }
      }
      return collections;
    },
  };
}

export function cosmosOrigin(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new UserError("Cosmos DB account URI should look like https://account.documents.azure.com.");
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".documents.azure.com")) {
    throw new UserError("Cosmos DB account URI should look like https://account.documents.azure.com.");
  }
  return url.origin;
}

/** Master-key HMAC used by the Cosmos DB REST API. The key itself is never returned. */
export function cosmosAuthorization(
  verb: string,
  resourceType: string,
  resourceLink: string,
  date: string,
  accountKey: string,
): string {
  const payload = `${verb.toLowerCase()}\n${resourceType.toLowerCase()}\n${resourceLink}\n${date.toLowerCase()}\n\n`;
  const signature = createHmac("sha256", Buffer.from(accountKey, "base64")).update(payload, "utf8").digest("base64");
  return encodeURIComponent(`type=master&ver=1.0&sig=${signature}`);
}

function readIds(body: unknown, key: string): string[] {
  if (typeof body !== "object" || body === null) return [];
  const rows = (body as Record<string, unknown>)[key];
  if (!Array.isArray(rows)) return [];
  const ids: string[] = [];
  for (const row of rows) {
    if (typeof row === "object" && row !== null && typeof (row as { id?: unknown }).id === "string") {
      ids.push((row as { id: string }).id);
    }
  }
  return ids;
}
