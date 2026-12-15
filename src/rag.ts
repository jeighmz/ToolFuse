import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { UserError } from "./errors.js";
import { parseDocumentBytes } from "./rag-ingest-parse.js";
import { chunksForParsedDocuments } from "./rag-ingest-preview.js";
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBED_MODEL,
  OllamaClient,
  type ChatMessage,
} from "./rag-ollama.js";
import {
  formatRetrievedContext,
  loadRagIndex,
  saveRagIndex,
  type IndexedChunk,
  type RagIndex,
  type RetrievalHit,
} from "./rag-store.js";
import type { VectorHit, VectorStoreKind, VectorStorePublicInfo } from "./vector-store.js";
import { resolveActiveVectorStore } from "./vector-store-registry.js";
import { getActiveVectorStorePublicInfo } from "./vector-store-config.js";

const TEXT_EXTENSIONS = new Set([".md", ".txt", ".markdown"]);

export type IngestOptions = {
  cwd: string;
  sourceDir: string;
  chatModel?: string;
  embedModel?: string;
  client?: OllamaClient;
  onProgress?: (message: string) => void;
};

export type IngestResult = {
  indexPath: string;
  sources: string[];
  chunkCount: number;
  chatModel: string;
  embedModel: string;
};

export type AskOptions = {
  cwd: string;
  question: string;
  topK?: number;
  client?: OllamaClient;
  onProgress?: (message: string) => void;
  /** Optional store override from the query-workspace selector. */
  storeKind?: VectorStoreKind | string;
};

export type AskResult = {
  answer: string;
  hits: RetrievalHit[];
  chatModel: string;
  embedModel: string;
  store: VectorStorePublicInfo;
};

function vectorHitsToRetrieval(hits: VectorHit[]): RetrievalHit[] {
  return hits.map((hit) => ({
    chunk: {
      id: hit.id,
      source: hit.source,
      text: hit.text,
      index: 0,
      embedding: [],
    },
    score: hit.score,
  }));
}

/** Collect .md / .txt files under a directory (non-recursive one level + recursive). */
export async function listDocFiles(sourceDir: string): Promise<string[]> {
  const root = path.resolve(sourceDir);
  const st = await stat(root).catch(() => null);
  if (!st) throw new UserError(`Could not find documents at ${sourceDir}. Check the path and try again.`);
  if (st.isFile()) {
    if (!TEXT_EXTENSIONS.has(path.extname(root).toLowerCase())) {
      throw new UserError(`Need a .md or .txt file. Got ${sourceDir}.`);
    }
    return [root];
  }

  const out: string[] = [];
  await walk(root, out);
  out.sort();
  if (out.length === 0) {
    throw new UserError(`No .md or .txt files found under ${sourceDir}. Add some and try again.`);
  }
  return out;
}

async function walk(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, out);
      continue;
    }
    if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
}

export async function ingestDocuments(options: IngestOptions): Promise<IngestResult> {
  const chatModel = options.chatModel ?? DEFAULT_CHAT_MODEL;
  const embedModel = options.embedModel ?? DEFAULT_EMBED_MODEL;
  const client = options.client ?? new OllamaClient();
  const notify = options.onProgress ?? (() => undefined);

  notify("Checking Ollama");
  await client.ensureModels([chatModel, embedModel]);

  notify("Reading documents");
  const files = await listDocFiles(options.sourceDir);
  const now = new Date().toISOString();
  const chunks: IndexedChunk[] = [];
  const sources: string[] = [];

  for (const file of files) {
    const rel = path.relative(options.cwd, file) || path.basename(file);
    sources.push(rel);
    const bytes = await readFile(file);
    const parsed = parseDocumentBytes(rel, bytes, { fileName: path.basename(file) });
    const pieces = chunksForParsedDocuments([{ ...parsed, rawBytes: bytes }]);
    notify(`Indexing ${rel} (${pieces.length} passages)`);
    for (const piece of pieces) {
      const embedText = piece.embedText ?? piece.text;
      const embedding = await client.embed(embedModel, embedText);
      chunks.push({
        id: piece.id,
        source: piece.source,
        text: embedText,
        index: piece.index,
        embedding,
      });
    }
  }

  if (chunks.length === 0) {
    throw new UserError("Those files had no usable text. Add some sentences, then try again.");
  }

  const index: RagIndex = {
    version: 1,
    createdAt: now,
    updatedAt: now,
    chatModel,
    embedModel,
    sources,
    chunks,
  };

  notify("Saving local index");
  const indexPath = await saveRagIndex(options.cwd, index);
  return {
    indexPath,
    sources,
    chunkCount: chunks.length,
    chatModel,
    embedModel,
  };
}

export async function askQuestion(options: AskOptions): Promise<AskResult> {
  const client = options.client ?? new OllamaClient();
  const notify = options.onProgress ?? (() => undefined);
  const topK = options.topK ?? 4;

  const store = await resolveActiveVectorStore({
    cwd: options.cwd,
    kind: options.storeKind,
  });
  const storeInfo = store.describe();
  const index = store.kind === "local" ? await loadRagIndex(options.cwd) : null;
  const chatModel = index?.chatModel ?? DEFAULT_CHAT_MODEL;
  const embedModel = index?.embedModel ?? DEFAULT_EMBED_MODEL;

  if (store.kind === "local" && (!index || index.chunks.length === 0)) {
    throw new UserError(
      "No local Q&A index yet. Run tfai rag ingest samples/rag first (or npm run rag:demo), or connect an external vector store.",
    );
  }

  notify("Checking Ollama");
  await client.ensureModels([chatModel, embedModel]);

  notify(store.kind === "local" ? "Searching your documents" : `Searching ${store.label}`);
  const queryEmbedding = await client.embed(embedModel, options.question);
  const vectorHits = await store.search(queryEmbedding, topK);
  const hits = vectorHitsToRetrieval(vectorHits);
  const context = formatRetrievedContext(hits);

  const corpusLabel =
    store.kind === "local" ? "local documents" : `${store.label} (${storeInfo.indexName})`;

  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "You answer questions for a small business using only the provided context passages. " +
        "If the context does not contain the answer, say you do not know from the available documents. " +
        "Be concise and concrete. Do not invent policies or numbers.",
    },
    {
      role: "user",
      content: `Context from ${corpusLabel}:\n\n${context}\n\nQuestion: ${options.question}`,
    },
  ];

  notify(`Asking ${chatModel}`);
  const answer = await client.chat(chatModel, messages);
  return {
    answer,
    hits,
    chatModel,
    embedModel,
    store: storeInfo,
  };
}

export async function activeRagStoreInfo(cwd: string): Promise<VectorStorePublicInfo> {
  return getActiveVectorStorePublicInfo(cwd);
}

export type { VectorStoreKind, VectorStorePublicInfo };

export function renderAskResult(result: AskResult): string {
  const sources = result.hits
    .map((h) => `- ${h.chunk.source} (score ${h.score.toFixed(3)})`)
    .join("\n");
  return `${result.answer}\n\nSources used:\n${sources || "- (none)"}`;
}
