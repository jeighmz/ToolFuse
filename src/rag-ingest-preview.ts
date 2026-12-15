import { DEFAULT_EMBED_MODEL } from "./rag-ollama.js";
import { chunkNormalizedDocument, type TextChunk } from "./rag-chunk.js";
import { UserError } from "./errors.js";
import {
  fetchDocumentFromUrl,
  parseDocumentBytes,
  type ParsedDocument,
} from "./rag-ingest-parse.js";
import { normalizeParsedDocument, type FormatStrategy, type NormalizedDocument } from "./rag-normalize.js";

export type IngestPreviewFileInput = {
  fileName: string;
  bytes: Buffer;
  contentType?: string;
};

export type IngestPreviewChunk = {
  index: number;
  headingPath?: string;
  /** Original chunk body (normalized content). */
  text: string;
  /** Exact string that would be sent to the embedding model. */
  embedText: string;
  charCount: number;
  wordCount: number;
  pageStart?: number;
  pageEnd?: number;
};

export type IngestPreviewDocument = {
  source: string;
  format: string;
  strategy: FormatStrategy;
  /** Left pane: extracted / normalized representation before embedding. */
  currentText: string;
  chunks: IngestPreviewChunk[];
  pipeline: string[];
};

export type IngestPreviewResult = {
  embedModel: string;
  documents: IngestPreviewDocument[];
  totalChunks: number;
};

export type BuildIngestPreviewOptions = {
  files?: IngestPreviewFileInput[];
  url?: string;
  fetchImpl?: typeof fetch;
  embedModel?: string;
};

function toPreviewChunks(chunks: TextChunk[]): IngestPreviewChunk[] {
  return chunks.map((chunk) => {
    const embedText = chunk.embedText ?? chunk.text;
    const body = chunk.text.trim();
    return {
      index: chunk.index,
      headingPath: chunk.headingPath,
      text: chunk.text,
      embedText,
      charCount: embedText.length,
      wordCount: chunk.wordCount ?? (body ? body.split(/\s+/).length : 0),
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
    };
  });
}

function previewFromNormalized(doc: NormalizedDocument, embedModel: string): IngestPreviewDocument {
  const chunks = chunkNormalizedDocument(doc);
  return {
    source: doc.source,
    format: doc.format,
    strategy: doc.strategy,
    currentText: doc.extractedText,
    chunks: toPreviewChunks(chunks),
    pipeline: [
      `${doc.format} file`,
      `normalize → ${doc.strategy.normalizeInto}`,
      `chunk → ${doc.strategy.chunking}`,
      `embed → ${embedModel}`,
      "vector + metadata → store",
    ],
  };
}

export function previewParsedDocument(
  parsed: ParsedDocument,
  options: { rawBytes?: Buffer; embedModel?: string } = {},
): IngestPreviewDocument {
  const normalized = normalizeParsedDocument(parsed, options.rawBytes);
  return previewFromNormalized(normalized, options.embedModel ?? DEFAULT_EMBED_MODEL);
}

export async function buildIngestPreview(options: BuildIngestPreviewOptions): Promise<IngestPreviewResult> {
  const files = options.files ?? [];
  const url = options.url?.trim() ?? "";
  if (files.length === 0 && !url) {
    throw new UserError("Drop a document or paste a URL to preview chunking.");
  }

  const embedModel = options.embedModel ?? DEFAULT_EMBED_MODEL;
  const documents: IngestPreviewDocument[] = [];

  for (const file of files) {
    const parsed = parseDocumentBytes(file.fileName, file.bytes, {
      contentType: file.contentType,
      fileName: file.fileName,
    });
    documents.push(previewParsedDocument(parsed, { rawBytes: file.bytes, embedModel }));
  }

  if (url) {
    const parsed = await fetchDocumentFromUrl(url, options.fetchImpl ?? fetch);
    documents.push(previewParsedDocument(parsed, { embedModel }));
  }

  const totalChunks = documents.reduce((sum, doc) => sum + doc.chunks.length, 0);
  if (totalChunks === 0) {
    throw new UserError("Those documents had no usable text after parsing.");
  }

  return { embedModel, documents, totalChunks };
}

/** Shared helper for ingest pipelines: parse → normalize → structure-aware chunks. */
export function chunksForParsedDocuments(
  docs: Array<ParsedDocument & { rawBytes?: Buffer }>,
): TextChunk[] {
  return docs.flatMap((doc) => {
    const normalized = normalizeParsedDocument(doc, doc.rawBytes);
    return chunkNormalizedDocument(normalized);
  });
}
