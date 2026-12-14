import { UserError } from "./errors.js";
import {
  publicInfoForPinecone,
  type PineconeStoreConfig,
  type VectorHit,
  type VectorStoreConnector,
  type VectorStorePublicInfo,
} from "./vector-store.js";

export type PineconeFetch = typeof fetch;

const PINECONE_API_VERSION = "2025-01";

function normalizeHost(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  return `https://${trimmed}`;
}

async function pineconeRequest(
  config: PineconeStoreConfig,
  path: string,
  init: RequestInit,
  fetchImpl: PineconeFetch,
): Promise<Response> {
  const url = `${normalizeHost(config.host)}${path}`;
  try {
    return await fetchImpl(url, {
      ...init,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "Api-Key": config.apiKey,
        "X-Pinecone-Api-Version": PINECONE_API_VERSION,
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "network error";
    throw new UserError(`Could not reach Pinecone at ${normalizeHost(config.host)} (${detail}).`);
  }
}

export function createPineconeVectorStore(
  config: PineconeStoreConfig,
  fetchImpl: PineconeFetch = fetch,
): VectorStoreConnector {
  const textField = config.textField ?? "text";
  const sourceField = config.sourceField ?? "source";
  const namespace = config.namespace ?? "";

  return {
    kind: "pinecone",
    label: "Pinecone",
    describe(): VectorStorePublicInfo {
      return publicInfoForPinecone(config, true);
    },
    async ping(): Promise<void> {
      const res = await pineconeRequest(
        config,
        "/describe_index_stats",
        { method: "POST", body: JSON.stringify({}) },
        fetchImpl,
      );
      if (!res.ok) {
        throw new UserError(
          `Pinecone ping failed (${res.status}). Check the API key and index host.`,
        );
      }
    },
    async search(queryEmbedding: number[], topK: number): Promise<VectorHit[]> {
      const res = await pineconeRequest(
        config,
        "/query",
        {
          method: "POST",
          body: JSON.stringify({
            vector: queryEmbedding,
            topK: Math.max(1, topK),
            includeMetadata: true,
            namespace,
          }),
        },
        fetchImpl,
      );
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new UserError(
          `Pinecone query failed (${res.status})${detail ? `: ${detail.slice(0, 240)}` : "."}`,
        );
      }
      const json = (await res.json()) as {
        matches?: Array<{
          id?: string;
          score?: number;
          metadata?: Record<string, unknown>;
        }>;
      };
      const hits: VectorHit[] = [];
      for (const match of json.matches ?? []) {
        const meta = match.metadata ?? {};
        const text = typeof meta[textField] === "string" ? meta[textField] : "";
        const source =
          typeof meta[sourceField] === "string"
            ? meta[sourceField]
            : typeof match.id === "string"
              ? match.id
              : "pinecone";
        if (!text.trim()) continue;
        hits.push({
          id: typeof match.id === "string" ? match.id : source,
          source,
          text,
          score: typeof match.score === "number" ? match.score : 0,
        });
      }
      return hits;
    },
  };
}
