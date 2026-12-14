import assert from "node:assert/strict";
import test from "node:test";
import { chunkText, cosineSimilarity } from "./rag-chunk.js";

test("chunkText returns empty for blank input", () => {
  assert.deepEqual(chunkText("doc.md", "   \n"), []);
});

test("chunkText keeps a short document as one chunk", () => {
  const chunks = chunkText("policy.md", "Returns within 30 days.");
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0]?.source, "policy.md");
  assert.equal(chunks[0]?.text, "Returns within 30 days.");
  assert.equal(chunks[0]?.id, "policy.md#0");
});

test("chunkText splits long prose with overlap", () => {
  const para = "Alpha sentence one. Beta sentence two. Gamma sentence three. ";
  const text = para.repeat(40);
  const chunks = chunkText("long.md", text, { size: 200, overlap: 40 });
  assert.ok(chunks.length >= 3);
  for (const [i, chunk] of chunks.entries()) {
    assert.ok(chunk.text.length > 0);
    assert.ok(chunk.text.length <= 220, `chunk ${i} too long: ${chunk.text.length}`);
    assert.equal(chunk.index, i);
  }
});

test("cosineSimilarity is 1 for identical vectors and 0 for orthogonal", () => {
  assert.equal(cosineSimilarity([1, 0, 0], [1, 0, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(cosineSimilarity([1, 1], [1, 0]) > 0.7);
  assert.equal(cosineSimilarity([], [1]), 0);
});
