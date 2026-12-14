import type { VectorStoreConnector, VectorStoreKind } from "./vector-store.js";
import {
  resolveVectorStoreSelection,
  resolveVectorStoreSelectionForKind,
} from "./vector-store-config.js";
import { createElasticsearchVectorStore, type ElasticsearchFetch } from "./vector-store-elasticsearch.js";
import { createPineconeVectorStore } from "./vector-store-pinecone.js";
import { createWeaviateVectorStore } from "./vector-store-weaviate.js";
import { createLocalVectorStore } from "./vector-store-local.js";
import { UserError } from "./errors.js";

export type CreateVectorStoreOptions = {
  cwd: string;
  fetchImpl?: ElasticsearchFetch;
  /** Optional one-off store override for RAG ask (does not rewrite config active). */
  kind?: VectorStoreKind | string;
};

export type VectorStoreFactory = (options: CreateVectorStoreOptions) => Promise<VectorStoreConnector>;

const remoteFactories: Partial<Record<Exclude<VectorStoreKind, "local">, VectorStoreFactory>> = {
  elasticsearch: async ({ cwd, fetchImpl }) => {
    const selection = await resolveVectorStoreSelection(cwd);
    if (selection.kind !== "elasticsearch") {
      throw new UserError("Elasticsearch is not the active vector store.");
    }
    return createElasticsearchVectorStore(selection.config, fetchImpl);
  },
  pinecone: async ({ cwd, fetchImpl }) => {
    const selection = await resolveVectorStoreSelection(cwd);
    if (selection.kind !== "pinecone") {
      throw new UserError("Pinecone is not the active vector store.");
    }
    return createPineconeVectorStore(selection.config, fetchImpl);
  },
  weaviate: async ({ cwd, fetchImpl }) => {
    const selection = await resolveVectorStoreSelection(cwd);
    if (selection.kind !== "weaviate") {
      throw new UserError("Weaviate is not the active vector store.");
    }
    return createWeaviateVectorStore(selection.config, fetchImpl);
  },
};

export function registerVectorStoreFactory(
  kind: Exclude<VectorStoreKind, "local">,
  factory: VectorStoreFactory,
): void {
  remoteFactories[kind] = factory;
}

export async function resolveActiveVectorStore(
  options: CreateVectorStoreOptions,
): Promise<VectorStoreConnector> {
  const selection = options.kind
    ? await resolveVectorStoreSelectionForKind(options.cwd, options.kind)
    : await resolveVectorStoreSelection(options.cwd);
  if (selection.kind === "local") {
    return createLocalVectorStore(options.cwd);
  }
  if (selection.kind === "elasticsearch") {
    return createElasticsearchVectorStore(selection.config, options.fetchImpl);
  }
  if (selection.kind === "pinecone") {
    return createPineconeVectorStore(selection.config, options.fetchImpl);
  }
  if (selection.kind === "weaviate") {
    return createWeaviateVectorStore(selection.config, options.fetchImpl);
  }
  throw new UserError(
    `Vector store is not implemented yet. Use local, elasticsearch, pinecone, or weaviate.`,
  );
}
