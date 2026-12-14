import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { UserError } from "./errors.js";
import { cosineSimilarity, type TextChunk } from "./rag-chunk.js";
import { assertSafeCwd } from "./store.js";

export const RAG_CHAT_MODEL = "llama3.2:3b";
export const RAG_EMBED_MODEL = "nomic-embed-text";

export type IndexedChunk = TextChunk & {
  embedding: number[];
};

export type RagIndex = {
  version: 1;
  createdAt: string;
  updatedAt: string;
  chatModel: string;
  embedModel: string;
  sources: string[];
  chunks: IndexedChunk[];
};

export type RetrievalHit = {
  chunk: IndexedChunk;
  score: number;
};

export function ragDir(cwd: string): string {
  return path.join(cwd, ".tfai", "rag");
}

export function ragIndexPath(cwd: string): string {
  return path.join(ragDir(cwd), "index.json");
}

async function ensureRagDir(cwd: string): Promise<string> {
  assertSafeCwd(cwd);
  const tfai = path.join(cwd, ".tfai");
  await mkdir(tfai, { recursive: true, mode: 0o700 });
  await chmod(tfai, 0o700);
  const dir = ragDir(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return dir;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseIndex(raw: unknown): RagIndex {
  if (!isRecord(raw)) throw new UserError("Local Q&A index is not a JSON object.");
  if (raw.version !== 1) throw new UserError("Local Q&A index was written by a different tfai version.");
  if (typeof raw.createdAt !== "string" || typeof raw.updatedAt !== "string") {
    throw new UserError("Local Q&A index is missing timestamps.");
  }
  if (typeof raw.chatModel !== "string" || typeof raw.embedModel !== "string") {
    throw new UserError("Local Q&A index is missing model names.");
  }
  if (!Array.isArray(raw.sources) || !raw.sources.every((s) => typeof s === "string")) {
    throw new UserError("Local Q&A index has a bad document list.");
  }
  if (!Array.isArray(raw.chunks)) throw new UserError("Local Q&A index has no passages.");

  const chunks: IndexedChunk[] = [];
  for (const [i, entry] of raw.chunks.entries()) {
    if (!isRecord(entry)) throw new UserError(`Q&A passage ${i} is not an object.`);
    if (
      typeof entry.id !== "string" ||
      typeof entry.source !== "string" ||
      typeof entry.text !== "string" ||
      typeof entry.index !== "number" ||
      !Array.isArray(entry.embedding)
    ) {
      throw new UserError(`Q&A passage ${i} is incomplete.`);
    }
    const embedding = entry.embedding.map((n) => Number(n));
    if (embedding.some((n) => !Number.isFinite(n))) {
      throw new UserError(`Q&A passage ${i} has a bad search vector.`);
    }
    chunks.push({
      id: entry.id,
      source: entry.source,
      text: entry.text,
      index: entry.index,
      embedding,
    });
  }

  return {
    version: 1,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    chatModel: raw.chatModel,
    embedModel: raw.embedModel,
    sources: raw.sources,
    chunks,
  };
}

export async function loadRagIndex(cwd: string): Promise<RagIndex | null> {
  try {
    const body = await readFile(ragIndexPath(cwd), "utf8");
    return parseIndex(JSON.parse(body) as unknown);
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") {
      return null;
    }
    if (err instanceof UserError) throw err;
    throw new UserError(
      "Could not read .tfai/rag/index.json. Delete the .tfai/rag/ folder and run tfai rag ingest again.",
    );
  }
}

export async function saveRagIndex(cwd: string, index: RagIndex): Promise<string> {
  await ensureRagDir(cwd);
  const file = ragIndexPath(cwd);
  const tmp = `${file}.${process.pid}.tmp`;
  const payload = `${JSON.stringify(index, null, 2)}\n`;
  try {
    await writeFile(tmp, payload, { encoding: "utf8", mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, file);
    await chmod(file, 0o600);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
  return file;
}

/** Rank chunks by cosine similarity to the query embedding. */
export function retrieveTopK(
  index: RagIndex,
  queryEmbedding: number[],
  k = 4,
): RetrievalHit[] {
  const scored = index.chunks.map((chunk) => ({
    chunk,
    score: cosineSimilarity(queryEmbedding, chunk.embedding),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(0, k));
}

export function formatRetrievedContext(hits: RetrievalHit[]): string {
  if (hits.length === 0) return "(no matching passages)";
  return hits
    .map((hit, i) => {
      const score = hit.score.toFixed(3);
      return `[${i + 1}] source=${hit.chunk.source} score=${score}\n${hit.chunk.text}`;
    })
    .join("\n\n");
}
