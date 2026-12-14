import { UserError } from "./errors.js";
import {
  publicInfoForWeaviate,
  type VectorHit,
  type VectorStoreConnector,
  type VectorStorePublicInfo,
  type WeaviateStoreConfig,
} from "./vector-store.js";

export type WeaviateFetch = typeof fetch;

function normalizeUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  return `https://${trimmed}`;
}

function authHeaders(config: WeaviateStoreConfig): Record<string, string> {
  if (config.apiKey && config.apiKey.trim()) {
    return { authorization: `Bearer ${config.apiKey.trim()}` };
  }
  return {};
}

async function weaviateRequest(
  config: WeaviateStoreConfig,
  path: string,
  init: RequestInit,
  fetchImpl: WeaviateFetch,
): Promise<Response> {
  const url = `${normalizeUrl(config.url)}${path}`;
  try {
    return await fetchImpl(url, {
      ...init,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...authHeaders(config),
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "network error";
    throw new UserError(`Could not reach Weaviate at ${normalizeUrl(config.url)} (${detail}).`);
  }
}

export function createWeaviateVectorStore(
  config: WeaviateStoreConfig,
  fetchImpl: WeaviateFetch = fetch,
): VectorStoreConnector {
  const textField = config.textField ?? "text";
  const sourceField = config.sourceField ?? "source";
  const collection = config.collection;

  return {
    kind: "weaviate",
    label: "Weaviate",
    describe(): VectorStorePublicInfo {
      return publicInfoForWeaviate(config, true);
    },
    async ping(): Promise<void> {
      const ready = await weaviateRequest(config, "/v1/.well-known/ready", { method: "GET" }, fetchImpl);
      if (!ready.ok) {
        throw new UserError(`Weaviate ready check failed (${ready.status}). Check the URL and API key.`);
      }
      const schema = await weaviateRequest(config, "/v1/schema", { method: "GET" }, fetchImpl);
      if (!schema.ok) {
        throw new UserError(`Weaviate schema lookup failed (${schema.status}). Check credentials.`);
      }
      const json = (await schema.json()) as { classes?: Array<{ class?: string; name?: string }> };
      const names = (json.classes ?? []).map((entry) => entry.class ?? entry.name ?? "");
      if (names.length > 0 && !names.includes(collection)) {
        throw new UserError(
          `Weaviate collection "${collection}" was not found. Available: ${names.filter(Boolean).slice(0, 8).join(", ") || "(none)"}.`,
        );
      }
    },
    async search(queryEmbedding: number[], topK: number): Promise<VectorHit[]> {
      const limit = Math.max(1, topK);
      const vectorLiteral = `[${queryEmbedding.join(",")}]`;
      const query = `{
  Get {
    ${collection}(
      nearVector: { vector: ${vectorLiteral} }
      limit: ${limit}
    ) {
      ${textField}
      ${sourceField}
      _additional { id distance }
    }
  }
}`;
      const res = await weaviateRequest(
        config,
        "/v1/graphql",
        { method: "POST", body: JSON.stringify({ query }) },
        fetchImpl,
      );
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new UserError(
          `Weaviate search failed (${res.status})${detail ? `: ${detail.slice(0, 240)}` : "."}`,
        );
      }
      const json = (await res.json()) as {
        data?: { Get?: Record<string, Array<Record<string, unknown>>> };
        errors?: Array<{ message?: string }>;
      };
      if (json.errors?.length) {
        throw new UserError(`Weaviate GraphQL error: ${json.errors[0]?.message ?? "unknown error"}`);
      }
      const rows = json.data?.Get?.[collection] ?? [];
      const hits: VectorHit[] = [];
      for (const row of rows) {
        const text = typeof row[textField] === "string" ? row[textField] : "";
        const additional = (row._additional as { id?: string; distance?: number } | undefined) ?? {};
        const source =
          typeof row[sourceField] === "string"
            ? row[sourceField]
            : typeof additional.id === "string"
              ? additional.id
              : "weaviate";
        if (!text.trim()) continue;
        const distance = typeof additional.distance === "number" ? additional.distance : 0;
        hits.push({
          id: typeof additional.id === "string" ? additional.id : source,
          source,
          text,
          score: 1 - distance,
        });
      }
      return hits;
    },
  };
}
