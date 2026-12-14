import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { askQuestion, ingestDocuments } from "./rag.js";
import type { ChatMessage, OllamaClient } from "./rag-ollama.js";
import { loadRagIndex, retrieveTopK } from "./rag-store.js";

/** Deterministic fake embeddings: bag-of-character trigrams hashed into a fixed vector. */
function fakeEmbed(text: string): number[] {
  const dim = 32;
  const v = Array.from({ length: dim }, () => 0);
  const normalized = text.toLowerCase();
  for (let i = 0; i < normalized.length - 2; i += 1) {
    const tri = normalized.slice(i, i + 3);
    let h = 0;
    for (let j = 0; j < tri.length; j += 1) h = (h * 31 + tri.charCodeAt(j)) >>> 0;
    const idx = h % dim;
    v[idx] = (v[idx] ?? 0) + 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

function mockOllama(answers: string[] = ["Because the policy says so."]): OllamaClient {
  let answerIdx = 0;
  return {
    baseUrl: "http://127.0.0.1:11434",
    ping: async () => undefined,
    ensureModels: async () => undefined,
    listModels: async () => ["llama3.2:3b", "nomic-embed-text"],
    embed: async (_model: string, text: string) => fakeEmbed(text),
    chat: async (_model: string, messages: ChatMessage[]) => {
      const last = messages[messages.length - 1]?.content ?? "";
      assert.match(last, /Context from local documents/);
      const next = answers[answerIdx] ?? answers[answers.length - 1] ?? "ok";
      answerIdx += 1;
      return next;
    },
  } as OllamaClient;
}

test("ingest + retrieve picks the return-policy chunk for a returns question", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-rag-"));
  try {
    const docs = path.join(cwd, "docs");
    await mkdir(docs);
    await writeFile(
      path.join(docs, "returns.md"),
      "Unworn boots may be returned within 30 days of delivery for a full refund.\n",
      "utf8",
    );
    await writeFile(
      path.join(docs, "hours.md"),
      "The Boulder flagship is open Monday through Saturday from 9am to 7pm Mountain.\n",
      "utf8",
    );

    const result = await ingestDocuments({
      cwd,
      sourceDir: docs,
      client: mockOllama(),
    });
    assert.equal(result.chunkCount >= 2, true);
    assert.equal(result.sources.length, 2);

    const index = await loadRagIndex(cwd);
    assert.ok(index);
    assert.equal(index.version, 1);
    assert.ok(index.chunks.every((c) => c.embedding.length === 32));

    const hits = retrieveTopK(index, fakeEmbed("What is the return window for boots?"), 2);
    assert.ok(hits.length >= 1);
    assert.match(hits[0]?.chunk.text ?? "", /30 days/i);
    assert.match(hits[0]?.chunk.source ?? "", /returns/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("askQuestion uses retrieved context and returns the model answer", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-rag-ask-"));
  try {
    const docs = path.join(cwd, "docs");
    await mkdir(docs);
    await writeFile(path.join(docs, "gift.txt"), "Gift cards never expire and have no inactivity fees.\n", "utf8");

    await ingestDocuments({ cwd, sourceDir: docs, client: mockOllama() });
    const asked = await askQuestion({
      cwd,
      question: "Do gift cards expire?",
      client: mockOllama(["Gift cards never expire."]),
    });
    assert.equal(asked.answer, "Gift cards never expire.");
    assert.ok(asked.hits.length >= 1);
    assert.match(asked.hits[0]?.chunk.text ?? "", /never expire/i);
    assert.equal(asked.store.kind, "local");
    assert.equal(asked.store.label, "Local document store");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("askQuestion fails plainly when there is no index", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-rag-empty-"));
  try {
    await assert.rejects(
      () => askQuestion({ cwd, question: "Anything?", client: mockOllama() }),
      /No local Q&A index/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
