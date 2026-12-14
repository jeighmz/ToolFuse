import { UserError } from "./errors.js";
import type {
  ElasticsearchStoreConfig,
  PineconeStoreConfig,
  VectorStorePublicInfo,
  WeaviateStoreConfig,
} from "./vector-store.js";
import {
  clearRemoteVectorStore,
  parseElasticsearchConfig,
  parsePineconeConfig,
  parseWeaviateConfig,
  saveElasticsearchConnection,
  savePineconeConnection,
  saveWeaviateConnection,
} from "./vector-store-config.js";
import { createElasticsearchVectorStore } from "./vector-store-elasticsearch.js";
import { createPineconeVectorStore } from "./vector-store-pinecone.js";
import { createWeaviateVectorStore } from "./vector-store-weaviate.js";

export type VectorStoreConnectInput = {
  kind?: string;
  host?: string;
  port?: number | string;
  index?: string;
  indexName?: string;
  /** Local document index path (informational / future wiring). */
  path?: string;
  /** Pinecone index host or Weaviate REST URL. */
  url?: string;
  /** Weaviate collection / class name. */
  collection?: string;
  className?: string;
  /** Pinecone namespace (optional). */
  namespace?: string;
  apiKey?: string;
  username?: string;
  password?: string;
  authType?: string;
  tls?: boolean | string;
  vectorField?: string;
  textField?: string;
  sourceField?: string;
};

export function connectInputToElasticsearchConfig(
  input: VectorStoreConnectInput,
): ElasticsearchStoreConfig {
  const kind = (input.kind ?? "elasticsearch").trim().toLowerCase();
  if (kind === "local") {
    throw new UserError("Local store does not use Elasticsearch settings.");
  }
  if (kind && kind !== "elasticsearch") {
    throw new UserError(`Expected elasticsearch settings, got "${kind}".`);
  }

  const authType = (input.authType ?? "").trim().toLowerCase();
  let auth: ElasticsearchStoreConfig["auth"] = { type: "none" };
  if (authType === "apikey" || authType === "api_key" || authType === "api-key" || input.apiKey) {
    auth = { type: "apiKey", apiKey: String(input.apiKey ?? "").trim() };
  } else if (authType === "basic" || input.username || input.password) {
    auth = {
      type: "basic",
      username: String(input.username ?? "").trim(),
      password: String(input.password ?? ""),
    };
  } else if (authType === "none") {
    auth = { type: "none" };
  }

  return parseElasticsearchConfig({
    host: input.host,
    port: input.port,
    index: input.index ?? input.indexName,
    auth,
    tls: input.tls,
    vectorField: input.vectorField,
    textField: input.textField,
    sourceField: input.sourceField,
  });
}

export function connectInputToPineconeConfig(input: VectorStoreConnectInput): PineconeStoreConfig {
  return parsePineconeConfig({
    apiKey: input.apiKey,
    host: input.host || input.url,
    index: input.index ?? input.indexName,
    namespace: input.namespace,
    textField: input.textField,
    sourceField: input.sourceField,
  });
}

export function connectInputToWeaviateConfig(input: VectorStoreConnectInput): WeaviateStoreConfig {
  return parseWeaviateConfig({
    url: input.url || input.host,
    apiKey: input.apiKey,
    collection: input.collection ?? input.className ?? input.index ?? input.indexName,
    textField: input.textField,
    sourceField: input.sourceField,
  });
}

export async function connectVectorStoreFromInput(
  cwd: string,
  input: VectorStoreConnectInput,
  options: { ping?: boolean } = {},
): Promise<VectorStorePublicInfo> {
  const kind = (input.kind ?? "elasticsearch").trim().toLowerCase() || "elasticsearch";
  if (kind === "local") {
    return clearRemoteVectorStore(cwd);
  }
  if (kind === "pinecone") {
    const config = connectInputToPineconeConfig(input);
    if (options.ping !== false) {
      await createPineconeVectorStore(config).ping();
    }
    return savePineconeConnection(cwd, config);
  }
  if (kind === "weaviate") {
    const config = connectInputToWeaviateConfig(input);
    if (options.ping !== false) {
      await createWeaviateVectorStore(config).ping();
    }
    return saveWeaviateConnection(cwd, config);
  }
  if (kind !== "elasticsearch") {
    throw new UserError(`Unknown vector store kind "${kind}". Use local, elasticsearch, pinecone, or weaviate.`);
  }
  const config = connectInputToElasticsearchConfig({ ...input, kind: "elasticsearch" });
  if (options.ping !== false) {
    await createElasticsearchVectorStore(config).ping();
  }
  return saveElasticsearchConnection(cwd, config);
}

export async function disconnectVectorStore(cwd: string): Promise<VectorStorePublicInfo> {
  return clearRemoteVectorStore(cwd);
}
