import { UserError } from "./errors.js";
import {
  formatRetrievedContext,
  loadRagIndex,
  retrieveTopK,
  type RetrievalHit,
} from "./rag-store.js";
import type { VectorHit, VectorStoreConnector, VectorStorePublicInfo } from "./vector-store.js";
import { localVectorStoreInfo } from "./vector-store.js";

export function retrievalHitsToVectorHits(hits: RetrievalHit[]): VectorHit[] {
  return hits.map((hit) => ({
    id: hit.chunk.id,
    source: hit.chunk.source,
    text: hit.chunk.text,
    score: hit.score,
  }));
}

export function createLocalVectorStore(cwd: string): VectorStoreConnector {
  return {
    kind: "local",
    label: "Local document store",
    describe(): VectorStorePublicInfo {
      return localVectorStoreInfo(true);
    },
    async ping(): Promise<void> {
      const index = await loadRagIndex(cwd);
      if (!index || index.chunks.length === 0) {
        throw new UserError(
          "No local Q&A index yet. Run tfai rag ingest samples/rag first (or npm run rag:demo).",
        );
      }
    },
    async search(queryEmbedding: number[], topK: number): Promise<VectorHit[]> {
      const index = await loadRagIndex(cwd);
      if (!index || index.chunks.length === 0) {
        throw new UserError(
          "No local Q&A index yet. Run tfai rag ingest samples/rag first (or npm run rag:demo).",
        );
      }
      return retrievalHitsToVectorHits(retrieveTopK(index, queryEmbedding, topK));
    },
  };
}

export { formatRetrievedContext };
