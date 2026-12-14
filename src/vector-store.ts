/**
 * Pluggable vector-store connectors for unstructured RAG retrieval.
 * Local index is the default; Elasticsearch, Pinecone, and Weaviate are remote backends.
 */

export type VectorStoreKind = "local" | "elasticsearch" | "pinecone" | "weaviate";

export type VectorStoreAuthMode = "none" | "apiKey" | "basic" | "local";

/** Safe-to-display connection summary — never includes secrets. */
export type VectorStorePublicInfo = {
  kind: VectorStoreKind;
  label: string;
  endpoint: string;
  indexName: string;
  authMode: VectorStoreAuthMode;
  active: boolean;
};

export type VectorHit = {
  id: string;
  source: string;
  text: string;
  score: number;
};

export type VectorStoreConnector = {
  readonly kind: VectorStoreKind;
  readonly label: string;
  describe(): VectorStorePublicInfo;
  ping(): Promise<void>;
  search(queryEmbedding: number[], topK: number): Promise<VectorHit[]>;
};

export type ElasticsearchAuthConfig =
  | { type: "none" }
  | { type: "apiKey"; apiKey: string }
  | { type: "basic"; username: string; password: string };

export type ElasticsearchStoreConfig = {
  kind: "elasticsearch";
  host: string;
  port: number;
  index: string;
  auth: ElasticsearchAuthConfig;
  /** Dense vector field name in the index mapping. */
  vectorField?: string;
  textField?: string;
  sourceField?: string;
  /** Use https when true (default false for local ES). */
  tls?: boolean;
};

/** Pinecone: Api-Key header + index host URL (data plane). Index name is for display/lookup. */
export type PineconeStoreConfig = {
  kind: "pinecone";
  apiKey: string;
  /** Index host, e.g. my-index-xxxx.svc.aped-xxxx.pinecone.io */
  host: string;
  /** Index name shown in the UI / config. */
  index: string;
  namespace?: string;
  textField?: string;
  sourceField?: string;
};

/** Weaviate: REST URL + optional API key + collection/class name. */
export type WeaviateStoreConfig = {
  kind: "weaviate";
  url: string;
  apiKey?: string;
  /** Collection / class name used in GraphQL Get. */
  collection: string;
  textField?: string;
  sourceField?: string;
};

export type RemoteVectorStoreConfig = ElasticsearchStoreConfig | PineconeStoreConfig | WeaviateStoreConfig;

export type VectorStoreFile = {
  version: 1;
  /** Active remote kind, or null/omitted to use the local document store. */
  active: Exclude<VectorStoreKind, "local"> | null;
  stores: {
    elasticsearch?: ElasticsearchStoreConfig;
    pinecone?: PineconeStoreConfig;
    weaviate?: WeaviateStoreConfig;
  };
};

export function isVectorStoreKind(value: string): value is VectorStoreKind {
  return value === "local" || value === "elasticsearch" || value === "pinecone" || value === "weaviate";
}

export function localVectorStoreInfo(active = true): VectorStorePublicInfo {
  return {
    kind: "local",
    label: "Local document store",
    endpoint: ".tfai/rag/index.json",
    indexName: "local",
    authMode: "local",
    active,
  };
}

export function publicInfoForElasticsearch(
  config: ElasticsearchStoreConfig,
  active: boolean,
): VectorStorePublicInfo {
  const scheme = config.tls ? "https" : "http";
  return {
    kind: "elasticsearch",
    label: "Elasticsearch",
    endpoint: `${scheme}://${config.host}:${config.port}`,
    indexName: config.index,
    authMode: config.auth.type === "apiKey" ? "apiKey" : config.auth.type === "basic" ? "basic" : "none",
    active,
  };
}

export function publicInfoForPinecone(config: PineconeStoreConfig, active: boolean): VectorStorePublicInfo {
  const host = config.host.trim().replace(/\/+$/, "");
  const endpoint = host.startsWith("http://") || host.startsWith("https://") ? host : `https://${host}`;
  return {
    kind: "pinecone",
    label: "Pinecone",
    endpoint,
    indexName: config.index,
    authMode: "apiKey",
    active,
  };
}

export function publicInfoForWeaviate(config: WeaviateStoreConfig, active: boolean): VectorStorePublicInfo {
  const raw = config.url.trim().replace(/\/+$/, "");
  const endpoint = raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`;
  return {
    kind: "weaviate",
    label: "Weaviate",
    endpoint,
    indexName: config.collection,
    authMode: config.apiKey?.trim() ? "apiKey" : "none",
    active,
  };
}
