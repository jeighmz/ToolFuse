import { UserError } from "./errors.js";
import {
  publicInfoForElasticsearch,
  type ElasticsearchStoreConfig,
  type VectorHit,
  type VectorStoreConnector,
  type VectorStorePublicInfo,
} from "./vector-store.js";

export type ElasticsearchFetch = typeof fetch;

function baseUrl(config: ElasticsearchStoreConfig): string {
  const scheme = config.tls ? "https" : "http";
  return `${scheme}://${config.host}:${config.port}`;
}

function authHeaders(config: ElasticsearchStoreConfig): Record<string, string> {
  if (config.auth.type === "apiKey") {
    return { authorization: `ApiKey ${config.auth.apiKey}` };
  }
  if (config.auth.type === "basic") {
    const token = Buffer.from(`${config.auth.username}:${config.auth.password}`, "utf8").toString("base64");
    return { authorization: `Basic ${token}` };
  }
  return {};
}

async function esRequest(
  config: ElasticsearchStoreConfig,
  path: string,
  init: RequestInit,
  fetchImpl: ElasticsearchFetch,
): Promise<Response> {
  const url = `${baseUrl(config)}${path}`;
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
    throw new UserError(`Could not reach Elasticsearch at ${baseUrl(config)} (${detail}).`);
  }
}

function mapHits(
  raw: unknown,
  textField: string,
  sourceField: string,
): VectorHit[] {
  if (typeof raw !== "object" || raw === null) return [];
  const hitsRoot = (raw as { hits?: { hits?: unknown } }).hits?.hits;
  if (!Array.isArray(hitsRoot)) return [];
  const out: VectorHit[] = [];
  for (const entry of hitsRoot) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as {
      _id?: unknown;
      _score?: unknown;
      _source?: Record<string, unknown>;
    };
    const sourceDoc = row._source ?? {};
    const text = typeof sourceDoc[textField] === "string" ? sourceDoc[textField] : "";
    const source =
      typeof sourceDoc[sourceField] === "string"
        ? sourceDoc[sourceField]
        : typeof row._id === "string"
          ? row._id
          : "elasticsearch";
    const id = typeof row._id === "string" ? row._id : source;
    const score = typeof row._score === "number" && Number.isFinite(row._score) ? row._score : 0;
    if (!text.trim()) continue;
    out.push({ id, source, text, score });
  }
  return out;
}

export type ElasticIndexableChunk = {
  id: string;
  source: string;
  text: string;
  embedding: number[];
  documentId?: string;
  title?: string;
  section?: string;
  pageStart?: number;
  pageEnd?: number;
};

/** Bulk-index embedded chunks into the configured Elasticsearch index. */
export async function indexDocumentsToElasticsearch(
  config: ElasticsearchStoreConfig,
  chunks: ElasticIndexableChunk[],
  fetchImpl: ElasticsearchFetch = fetch,
): Promise<number> {
  if (chunks.length === 0) return 0;
  const vectorField = config.vectorField ?? "embedding";
  const textField = config.textField ?? "text";
  const sourceField = config.sourceField ?? "source";

  const lines: string[] = [];
  for (const chunk of chunks) {
    lines.push(JSON.stringify({ index: { _index: config.index, _id: chunk.id } }));
    lines.push(
      JSON.stringify({
        [textField]: chunk.text,
        [sourceField]: chunk.source,
        [vectorField]: chunk.embedding,
        document_id: chunk.documentId ?? chunk.source,
        chunk_id: chunk.id,
        ...(chunk.title ? { title: chunk.title } : {}),
        ...(chunk.section ? { section: chunk.section } : {}),
        ...(chunk.pageStart ? { page_start: chunk.pageStart } : {}),
        ...(chunk.pageEnd ? { page_end: chunk.pageEnd } : {}),
      }),
    );
  }
  const body = `${lines.join("\n")}\n`;
  const res = await esRequest(
    config,
    "/_bulk",
    { method: "POST", body, headers: { "content-type": "application/x-ndjson" } },
    fetchImpl,
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new UserError(
      `Elasticsearch bulk index failed (${res.status})${detail ? `: ${detail.slice(0, 240)}` : "."}`,
    );
  }
  const json = (await res.json()) as { errors?: boolean; items?: Array<Record<string, { status?: number; error?: unknown }>> };
  if (json.errors) {
    const first = json.items?.find((item) => item.index?.error || item.create?.error);
    const err = first?.index?.error ?? first?.create?.error;
    throw new UserError(
      `Elasticsearch rejected one or more documents${err ? `: ${JSON.stringify(err).slice(0, 240)}` : "."}`,
    );
  }
  return chunks.length;
}

export function createElasticsearchVectorStore(
  config: ElasticsearchStoreConfig,
  fetchImpl: ElasticsearchFetch = fetch,
): VectorStoreConnector {
  const vectorField = config.vectorField ?? "embedding";
  const textField = config.textField ?? "text";
  const sourceField = config.sourceField ?? "source";

  return {
    kind: "elasticsearch",
    label: "Elasticsearch",
    describe(): VectorStorePublicInfo {
      return publicInfoForElasticsearch(config, true);
    },
    async ping(): Promise<void> {
      const res = await esRequest(config, "/", { method: "GET" }, fetchImpl);
      if (!res.ok) {
        throw new UserError(`Elasticsearch ping failed (${res.status}). Check host, port, and credentials.`);
      }
      const indexRes = await esRequest(config, `/${encodeURIComponent(config.index)}`, { method: "HEAD" }, fetchImpl);
      if (indexRes.status === 404) {
        throw new UserError(`Elasticsearch index "${config.index}" was not found.`);
      }
      if (!indexRes.ok && indexRes.status !== 200) {
        // Some clusters disallow HEAD; try GET mapping as a soft check.
        const mapRes = await esRequest(
          config,
          `/${encodeURIComponent(config.index)}/_mapping`,
          { method: "GET" },
          fetchImpl,
        );
        if (!mapRes.ok) {
          throw new UserError(
            `Could not open Elasticsearch index "${config.index}" (${mapRes.status}). Check the name and credentials.`,
          );
        }
      }
    },
    async search(queryEmbedding: number[], topK: number): Promise<VectorHit[]> {
      const size = Math.max(1, topK);
      const knnBody = {
        size,
        knn: {
          field: vectorField,
          query_vector: queryEmbedding,
          k: size,
          num_candidates: Math.max(size * 4, 50),
        },
        _source: [textField, sourceField],
      };

      let res = await esRequest(
        config,
        `/${encodeURIComponent(config.index)}/_search`,
        { method: "POST", body: JSON.stringify(knnBody) },
        fetchImpl,
      );

      if (res.status === 400) {
        // Older clusters: cosine script_score fallback.
        const scriptBody = {
          size,
          query: {
            script_score: {
              query: { match_all: {} },
              script: {
                source: `cosineSimilarity(params.query_vector, '${vectorField}') + 1.0`,
                params: { query_vector: queryEmbedding },
              },
            },
          },
          _source: [textField, sourceField],
        };
        res = await esRequest(
          config,
          `/${encodeURIComponent(config.index)}/_search`,
          { method: "POST", body: JSON.stringify(scriptBody) },
          fetchImpl,
        );
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new UserError(
          `Elasticsearch search failed (${res.status})${detail ? `: ${detail.slice(0, 240)}` : "."}`,
        );
      }
      const json = (await res.json()) as unknown;
      return mapHits(json, textField, sourceField);
    },
  };
}
