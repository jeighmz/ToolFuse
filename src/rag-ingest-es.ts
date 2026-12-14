import { chunkText } from "./rag-chunk.js";
import { DEFAULT_EMBED_MODEL, OllamaClient } from "./rag-ollama.js";
import { UserError } from "./errors.js";
import {
  fetchDocumentFromUrl,
  parseDocumentBytes,
  type ParsedDocument,
} from "./rag-ingest-parse.js";
import type { ElasticsearchStoreConfig } from "./vector-store.js";
import { resolveVectorStoreSelection } from "./vector-store-config.js";
import {
  createElasticsearchVectorStore,
  indexDocumentsToElasticsearch,
  type ElasticsearchFetch,
} from "./vector-store-elasticsearch.js";

export type IngestProgress = {
  stage: "fetch" | "parse" | "chunk" | "embed" | "index" | "done" | "error";
  message: string;
  chunkCount?: number;
  indexed?: number;
};

export type IngestFileInput = {
  fileName: string;
  bytes: Buffer;
  contentType?: string;
};

export type IngestToElasticsearchOptions = {
  cwd: string;
  files?: IngestFileInput[];
  url?: string;
  client?: OllamaClient;
  fetchImpl?: ElasticsearchFetch;
  embedModel?: string;
  onProgress?: (event: IngestProgress) => void;
};

export type IngestToElasticsearchResult = {
  sources: string[];
  chunkCount: number;
  indexed: number;
  indexName: string;
  endpoint: string;
};

async function parseInputs(
  options: IngestToElasticsearchOptions,
  notify: (event: IngestProgress) => void,
): Promise<ParsedDocument[]> {
  const docs: ParsedDocument[] = [];
  const files = options.files ?? [];
  const url = options.url?.trim() ?? "";

  if (files.length === 0 && !url) {
    throw new UserError("Drop a document or paste a URL to ingest.");
  }

  for (const file of files) {
    notify({ stage: "parse", message: `Parsing ${file.fileName}` });
    docs.push(
      parseDocumentBytes(file.fileName, file.bytes, {
        contentType: file.contentType,
        fileName: file.fileName,
      }),
    );
  }

  if (url) {
    notify({ stage: "fetch", message: `Fetching ${url}` });
    docs.push(await fetchDocumentFromUrl(url, options.fetchImpl ?? fetch));
  }

  return docs;
}

export async function ingestDocumentsToActiveElasticsearch(
  options: IngestToElasticsearchOptions,
): Promise<IngestToElasticsearchResult> {
  const notify = options.onProgress ?? (() => undefined);
  const selection = await resolveVectorStoreSelection(options.cwd);
  if (selection.kind !== "elasticsearch") {
    throw new UserError(
      "Ingestion into Elasticsearch needs an active Elasticsearch vector store. Connect one in the ETL workspace first.",
    );
  }

  const docs = await parseInputs(options, notify);
  notify({ stage: "chunk", message: "Chunking documents" });
  const chunks = docs.flatMap((doc) => chunkText(doc.source, doc.text));
  if (chunks.length === 0) {
    throw new UserError("Those documents had no usable text after parsing.");
  }

  const embedModel = options.embedModel ?? DEFAULT_EMBED_MODEL;
  const client = options.client ?? new OllamaClient();
  notify({ stage: "embed", message: `Embedding ${chunks.length} chunks with ${embedModel}`, chunkCount: chunks.length });
  await client.ensureModels([embedModel]);

  const embedded: Array<{ id: string; source: string; text: string; embedding: number[] }> = [];
  for (const chunk of chunks) {
    const embedding = await client.embed(embedModel, chunk.text);
    embedded.push({
      id: chunk.id,
      source: chunk.source,
      text: chunk.text,
      embedding,
    });
  }

  notify({ stage: "index", message: `Indexing into ${selection.config.index}`, chunkCount: embedded.length });
  // Ensure cluster is reachable before bulk write
  await createElasticsearchVectorStore(selection.config, options.fetchImpl).ping();
  const indexed = await indexDocumentsToElasticsearch(selection.config, embedded, options.fetchImpl);

  notify({
    stage: "done",
    message: `Indexed ${indexed} chunks into ${selection.config.index}`,
    chunkCount: embedded.length,
    indexed,
  });

  return {
    sources: docs.map((d) => d.source),
    chunkCount: embedded.length,
    indexed,
    indexName: selection.config.index,
    endpoint: selection.info.endpoint,
  };
}

export type { ElasticsearchStoreConfig };
