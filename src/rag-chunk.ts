export type TextChunk = {
  id: string;
  source: string;
  text: string;
  index: number;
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
