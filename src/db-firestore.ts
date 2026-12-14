import type { DbCollection, DbFetch, StructuredDbConnector, StructuredDbDeps } from "./db-connector.js";
import { UserError } from "./errors.js";
import { googleAccessToken, type ServiceAccount } from "./google-service-account.js";

const DATASTORE_SCOPE = "https://www.googleapis.com/auth/datastore";
const REFUSED = "Firestore refused the service account. Check the key file and that the Firestore API is enabled.";

export type { ServiceAccount };

export type FirestoreConfig = {
  projectId: string;
  serviceAccount: ServiceAccount;
  databaseId?: string;
};

export { parseServiceAccount } from "./google-service-account.js";

export function createFirestoreConnector(
  config: FirestoreConfig,
  deps: StructuredDbDeps = {},
): StructuredDbConnector {
  const fetchImpl: DbFetch = deps.fetch ?? (globalThis.fetch as unknown as DbFetch);
  const databaseId = config.databaseId?.trim() || "(default)";
  const databaseUrl = firestoreDatabaseUrl(config.projectId, databaseId);
  let cached: { token: string; exp: number } | null = null;

  async function accessToken(): Promise<string> {
    const now = Math.floor((deps.now ?? (() => new Date()))().getTime() / 1000);
    if (cached && cached.exp > now + 60) return cached.token;
    const issued = await googleAccessToken(config.serviceAccount, DATASTORE_SCOPE, { fetch: fetchImpl, now: deps.now }, REFUSED);
    cached = { token: issued.token, exp: now + issued.expiresIn };
    return issued.token;
  }

  async function authorized(url: string, init: RequestInit): Promise<unknown> {
    const token = await accessToken();
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
    };
    if (init.body) headers["content-type"] = "application/json";
    const response = await fetchImpl(url, { ...init, headers });
    if (response.status === 401 || response.status === 403) {
      throw new UserError(REFUSED);
    }
    if (!response.ok) {
      throw new UserError("Could not reach Firestore. Check the project id and the network.");
    }
    return response.json();
  }

  return {
    kind: "firestore",
    label: "Google Cloud Firestore",
    describe() {
      return {
        kind: "firestore",
        label: "Google Cloud Firestore",
        target: `projects/${config.projectId}/databases/${databaseId}`,
        authMode: "serviceAccount",
      };
    },
    async ping() {
      await authorized(databaseUrl, { method: "GET" });
    },
    async listCollections() {
      const body = await authorized(`${databaseUrl}/documents:listCollectionIds`, {
        method: "POST",
        body: JSON.stringify({ pageSize: 100 }),
      });
      const ids = Array.isArray((body as { collectionIds?: unknown }).collectionIds)
        ? ((body as { collectionIds: unknown[] }).collectionIds.filter((id) => typeof id === "string") as string[])
        : [];
      const collections: DbCollection[] = ids.map((name) => ({ name, columns: [] }));
      return collections;
    },
  };
}

export function firestoreDatabaseUrl(projectId: string, databaseId: string): string {
  const database = databaseId === "(default)" ? "(default)" : encodeURIComponent(databaseId);
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${database}`;
}
