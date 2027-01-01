import type { DocElement, NormalizedDocument } from "./rag-normalize.js";

export type TextChunk = {
  id: string;
  source: string;
  text: string;
  index: number;
  /** Heading breadcrumb used when embedding (Markdown / HTML / PDF). */
  headingPath?: string;
  /** Exact string sent to the embedding model (may include heading context). */
  embedText?: string;
  /** PDF section chunk metadata. Pages are 1-based when the layout parser found them. */
  title?: string;
  section?: string;
  pageStart?: number;
  pageEnd?: number;
  wordCount?: number;
};

export type ChunkOptions = {
  /** Target characters per chunk (approximate). */
  size?: number;
  /** Overlap between consecutive chunks. */
  overlap?: number;
};

const DEFAULT_SIZE = 700;
const DEFAULT_OVERLAP = 100;

/**
 * Split plain text into overlapping chunks on paragraph/sentence boundaries
 * when possible. Pure function — no I/O, no Ollama.
 */
export function chunkText(source: string, text: string, options: ChunkOptions = {}): TextChunk[] {
  const size = options.size ?? DEFAULT_SIZE;
  const overlap = Math.min(options.overlap ?? DEFAULT_OVERLAP, Math.max(0, size - 1));
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const pieces = splitIntoPieces(normalized, size);
  const chunks: TextChunk[] = [];
  let index = 0;

  for (const piece of pieces) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    chunks.push({
      id: `${source}#${index}`,
      source,
      text: trimmed,
      index,
    });
    index += 1;
  }

  if (chunks.length <= 1 || overlap === 0) return chunks;

  // Rebuild with overlap by sliding a window over a soft-joined stream.
  return chunkWithOverlap(source, normalized, size, overlap);
}

function splitIntoPieces(text: string, size: number): string[] {
  if (text.length <= size) return [text];

  const paragraphs = text.split(/\n{2,}/);
  const pieces: string[] = [];
  let buf = "";

  for (const para of paragraphs) {
    const block = para.trim();
    if (!block) continue;
    if (buf.length === 0) {
      buf = block;
      continue;
    }
    if (buf.length + 2 + block.length <= size) {
      buf = `${buf}\n\n${block}`;
      continue;
    }
    pieces.push(...splitLongBlock(buf, size));
    buf = block;
  }
  if (buf) pieces.push(...splitLongBlock(buf, size));
  return pieces;
}

function splitLongBlock(block: string, size: number): string[] {
  if (block.length <= size) return [block];

  const sentences = block.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let buf = "";

  for (const sentence of sentences) {
    if (buf.length === 0) {
      buf = sentence;
      continue;
    }
    if (buf.length + 1 + sentence.length <= size) {
      buf = `${buf} ${sentence}`;
      continue;
    }
    out.push(buf);
    buf = sentence;
  }
  if (buf) {
    if (buf.length <= size) out.push(buf);
    else {
      for (let i = 0; i < buf.length; i += size) {
        out.push(buf.slice(i, i + size));
      }
    }
  }
  return out;
}

function chunkWithOverlap(source: string, text: string, size: number, overlap: number): TextChunk[] {
  const chunks: TextChunk[] = [];
  let start = 0;
  let index = 0;

  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const breakAt = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(". "), window.lastIndexOf(" "));
      if (breakAt > size * 0.4) end = start + breakAt + (window[breakAt] === "." ? 1 : 0);
    }
    const slice = text.slice(start, end).trim();
    if (slice) {
      chunks.push({ id: `${source}#${index}`, source, text: slice, index });
      index += 1;
    }
    if (end >= text.length) break;
    start = Math.max(0, end - overlap);
    // Avoid infinite loop on pathological overlap.
    if (start >= end) start = end;
  }

  return chunks;
}

/**
 * Structure-aware chunking over a normalized document.
 * Heading sections stay together; CSV/JSON records become one embed unit each;
 * plain / PDF text falls back to overlapping sentence chunks.
 */
export function chunkNormalizedDocument(
  doc: NormalizedDocument,
  options: ChunkOptions = {},
): TextChunk[] {
  const format = doc.format;
  if (format === "csv" || format === "json") {
    return chunkRecords(doc, options);
  }
  if (format === "pdf") {
    return chunkPdfSections(doc);
  }
  if (format === "md" || format === "markdown" || format === "html" || format === "htm") {
    return chunkByHeadings(doc, options);
  }
  return finalizeEmbedText(chunkText(doc.source, doc.extractedText || "", options));
}

const PDF_TARGET_WORDS = 300;
const PDF_MAX_WORDS = 400;
const PDF_SENTENCE_OVERLAP = 1;

/**
 * Section first, then sentences. A section under 400 words stays whole.
 * Longer sections split near 300 words with one sentence of overlap.
 */
function chunkPdfSections(doc: NormalizedDocument): TextChunk[] {
  const sections = groupByHeadingPath(doc.elements);
  if (sections.length === 0) {
    return finalizeEmbedText(chunkText(doc.source, doc.extractedText || ""));
  }
  const chunks: TextChunk[] = [];
  let index = 0;
  for (const section of sections) {
    const body = section.body.trim();
    if (!body) continue;
    const path = section.path.filter(Boolean).join(" > ");
    const pieces = chunkBySentences(body, PDF_TARGET_WORDS, PDF_MAX_WORDS, PDF_SENTENCE_OVERLAP);
    for (const text of pieces) {
      const preface = [
        doc.title ? `Document: ${doc.title}` : "",
        path ? `Section: ${path}` : "",
      ].filter(Boolean).join("\n");
      const embedText = preface ? `${preface}\n\n${text}` : text;
      chunks.push({
        id: `${doc.source}#${index}`,
        source: doc.source,
        text,
        embedText,
        headingPath: path || undefined,
        title: doc.title,
        section: path || undefined,
        pageStart: section.pageStart,
        pageEnd: section.pageEnd,
        wordCount: wordCount(text),
        index,
      });
      index += 1;
    }
  }
  return chunks;
}

export function chunkBySentences(
  text: string,
  targetWords = PDF_TARGET_WORDS,
  maxWords = PDF_MAX_WORDS,
  overlapSentences = PDF_SENTENCE_OVERLAP,
): string[] {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return [];
  if (wordCount(trimmed) <= maxWords) return [trimmed];

  const sentences = trimmed.split(/(?<=[.!?])\s+(?=[A-Z(“"])/).map((sentence) => sentence.trim()).filter(Boolean);
  const target = Math.max(1, Math.min(targetWords, maxWords));
  const chunks: string[] = [];
  let buf: string[] = [];
  let count = 0;
  for (const sentence of sentences) {
    const words = wordCount(sentence);
    if (words > maxWords) {
      if (buf.length) chunks.push(buf.join(" "));
      for (const part of wordWindows(sentence, target)) chunks.push(part);
      buf = [];
      count = 0;
      continue;
    }

    const nearTarget = count >= target * 0.6 && count + words > target;
    if (count + words > maxWords || nearTarget) {
      chunks.push(buf.join(" "));
      buf = overlapSentences > 0 ? buf.slice(-overlapSentences) : [];
      count = wordCount(buf.join(" "));
      // Retain only whole sentences that fit alongside the new sentence.
      while (count + words > maxWords) count -= wordCount(buf.shift()!);
    }
    buf.push(sentence);
    count += words;
  }
  if (buf.length) chunks.push(buf.join(" "));
  return chunks;
}

function wordWindows(text: string, targetWords: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i += targetWords) {
    out.push(words.slice(i, i + targetWords).join(" "));
  }
  return out;
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function finalizeEmbedText(chunks: TextChunk[]): TextChunk[] {
  return chunks.map((chunk) => ({
    ...chunk,
    embedText: chunk.embedText ?? chunk.text,
  }));
}

function chunkRecords(doc: NormalizedDocument, options: ChunkOptions): TextChunk[] {
  const size = options.size ?? DEFAULT_SIZE;
  const records = doc.elements.filter((el) => el.kind === "record" || el.kind === "paragraph" || el.kind === "list_item");
  if (records.length === 0) {
    return finalizeEmbedText(chunkText(doc.source, doc.extractedText, options));
  }

  // One semantic object / row per chunk (split only when a single record is huge).
  const chunks: TextChunk[] = [];
  let index = 0;
  for (const el of records) {
    const piece = el.text.trim();
    if (!piece) continue;
    if (piece.length <= size) {
      chunks.push({
        id: `${doc.source}#${index}`,
        source: doc.source,
        text: piece,
        embedText: piece,
        index,
      });
      index += 1;
      continue;
    }
    for (const part of chunkText(`${doc.source}#${index}`, piece, options)) {
      chunks.push({
        id: `${doc.source}#${index}`,
        source: doc.source,
        text: part.text,
        embedText: part.text,
        index,
      });
      index += 1;
    }
  }
  return chunks;
}

function chunkByHeadings(doc: NormalizedDocument, options: ChunkOptions): TextChunk[] {
  const size = options.size ?? DEFAULT_SIZE;
  const overlap = options.overlap ?? DEFAULT_OVERLAP;
  const sections = groupByHeadingPath(doc.elements);
  if (sections.length === 0) {
    return finalizeEmbedText(chunkText(doc.source, doc.extractedText, options));
  }

  const chunks: TextChunk[] = [];
  let index = 0;
  for (const section of sections) {
    const body = section.body.trim();
    if (!body) continue;
    const path = section.path.filter(Boolean).join(" > ");
    const bodies =
      body.length <= size
        ? [body]
        : chunkText(`${doc.source}:${path}`, body, { size, overlap }).map((piece) => piece.text);
    for (const text of bodies) {
      const embedText = path ? `${path}\n${text}` : text;
      chunks.push({
        id: `${doc.source}#${index}`,
        source: doc.source,
        text,
        embedText,
        headingPath: path || undefined,
        index,
      });
      index += 1;
    }
  }
  return chunks;
}

function groupByHeadingPath(elements: DocElement[]): Array<{
  path: string[];
  body: string;
  pageStart?: number;
  pageEnd?: number;
}> {
  const sections: Array<{ path: string[]; body: string; pageStart?: number; pageEnd?: number }> = [];
  const stack: string[] = [];
  let body: string[] = [];
  let pageStart: number | undefined;
  let pageEnd: number | undefined;

  const notePage = (page?: number) => {
    if (!page) return;
    pageStart = pageStart === undefined ? page : Math.min(pageStart, page);
    pageEnd = pageEnd === undefined ? page : Math.max(pageEnd, page);
  };

  const flush = () => {
    if (body.length === 0) return;
    sections.push({ path: [...stack], body: body.join("\n\n"), pageStart, pageEnd });
    body = [];
    pageStart = undefined;
    pageEnd = undefined;
  };

  for (const el of elements) {
    if (el.kind === "heading") {
      flush();
      stack.length = Math.max(0, el.level - 1);
      stack[el.level - 1] = el.text;
      stack.length = el.level;
      notePage(el.page);
      continue;
    }
    notePage(el.page);
    if (el.kind === "list_item") body.push(`- ${el.text}`);
    else body.push(el.text);
  }
  flush();
  return sections;
}

/** Cosine similarity between two equal-length vectors. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
