import assert from "node:assert/strict";
import test from "node:test";
import { chunkBySentences, chunkNormalizedDocument } from "./rag-chunk.js";
import { parseDocumentBytes } from "./rag-ingest-parse.js";
import { buildIngestPreview, previewParsedDocument } from "./rag-ingest-preview.js";
import { normalizeParsedDocument } from "./rag-normalize.js";

test("markdown normalizes headings and chunks with heading path in embed text", () => {
  const md = `# Diabetes
## Treatment
### Medication
Metformin is first-line therapy for many adults.
`;
  const parsed = parseDocumentBytes("diabetes.md", Buffer.from(md, "utf8"));
  const normalized = normalizeParsedDocument(parsed);
  assert.equal(normalized.format, "md");
  assert.match(normalized.strategy.chunking, /heading/i);
  assert.ok(normalized.elements.some((el) => el.kind === "heading" && el.text === "Medication"));

  const chunks = chunkNormalizedDocument(normalized, { size: 400, overlap: 40 });
  assert.ok(chunks.length >= 1);
  assert.ok(chunks.some((chunk) => (chunk.embedText ?? "").includes("Diabetes") && (chunk.embedText ?? "").includes("Metformin")));
});

test("CSV keeps quoted newlines, commas and escaped quotes in a single record", () => {
  const csv = 'item,notes,price\r\nBoots,"Blue, ""wide""\r\nsize 10",79\r\n\r\nSocks,Red,9';
  const preview = previewParsedDocument(parseDocumentBytes("stock.csv", Buffer.from(csv)));
  assert.deepEqual(preview.chunks.map((chunk) => chunk.embedText), [
    'item: Boots. notes: Blue, "wide"\nsize 10. price: 79.',
    "item: Socks. notes: Red. price: 9.",
  ]);
});

test("csv rows become record chunks", () => {
  const csv = `patient_id,clinic,diagnosis\n123,NYC,ACL Tear\n124,Brooklyn,Back Pain\n`;
  const parsed = parseDocumentBytes("patients.csv", Buffer.from(csv, "utf8"));
  const preview = previewParsedDocument(parsed);
  assert.equal(preview.format, "csv");
  assert.ok(preview.chunks.length >= 2);
  assert.match(preview.chunks[0]!.embedText, /clinic: NYC/i);
  assert.match(preview.chunks[0]!.embedText, /diagnosis: ACL Tear/i);
});

test("json objects serialize fields and skip id-like keys in prose", () => {
  const json = JSON.stringify({
    patient_id: "123",
    referral: { reason: "Persistent knee pain", clinic: "Sports Medicine" },
  });
  const parsed = parseDocumentBytes("referral.json", Buffer.from(json, "utf8"));
  const preview = previewParsedDocument(parsed);
  assert.equal(preview.format, "json");
  assert.match(preview.currentText, /Persistent knee pain/);
  assert.doesNotMatch(preview.chunks.map((c) => c.embedText).join("\n"), /patient_id: 123/);
});

test("JSON with only excluded fields never falls back to embedding the raw document", async () => {
  const file = {
    fileName: "ids.json",
    bytes: Buffer.from(JSON.stringify([{ id: 91 }, { metadata: { patient_id: "example-id" } }])),
  };
  const preview = previewParsedDocument(parseDocumentBytes(file.fileName, file.bytes));
  assert.equal(preview.currentText, "");
  assert.deepEqual(preview.chunks, []);
  await assert.rejects(buildIngestPreview({ files: [file] }), /no usable text/i);

  const mixed = await buildIngestPreview({
    files: [file, { fileName: "notes.txt", bytes: Buffer.from("Returns accepted.") }],
  });
  assert.equal(mixed.totalChunks, 1);
  assert.equal(mixed.documents[1]?.chunks[0]?.embedText, "Returns accepted.");
});

test("html strips nav chrome when raw bytes are provided", () => {
  const html = `<html><nav>Home About Login</nav><article><h1>Heart Disease</h1><h2>Symptoms</h2><p>Chest pain and fatigue.</p></article><footer>Copyright</footer></html>`;
  const bytes = Buffer.from(html, "utf8");
  const parsed = parseDocumentBytes("heart.html", bytes, { contentType: "text/html" });
  const normalized = normalizeParsedDocument(parsed, bytes);
  assert.equal(normalized.format, "html");
  assert.match(normalized.extractedText, /Heart Disease/);
  assert.match(normalized.extractedText, /Chest pain/);
  assert.doesNotMatch(normalized.extractedText, /Copyright/);
});

test("pdf markdown becomes section chunks with page and word metadata", () => {
  const sentences = Array.from(
    { length: 40 },
    (_, i) => `Sentence ${i} explains the footwear rule in plain language.`,
  ).join(" ");
  const markdown = [
    "<!-- page:1 -->",
    "# Safety Footwear Policy",
    "",
    "[paragraph]",
    sentences,
    "",
    "<!-- page:2 -->",
    "## Responsibilities",
    "",
    "[paragraph]",
    "Employees shall wear approved shoes. Managers shall verify the purchase.",
  ].join("\n");
  const normalized = normalizeParsedDocument({
    source: "policy.pdf",
    text: markdown,
    format: "pdf",
  });
  assert.match(normalized.extractedText, /\[page 1\]/);
  assert.match(normalized.extractedText, /\[paragraph\]/);
  assert.doesNotMatch(normalized.extractedText, /FO OTWEA/);

  const chunks = chunkNormalizedDocument(normalized);
  assert.ok(chunks.length >= 2);
  assert.match(chunks[0]?.embedText ?? "", /Document: Safety Footwear Policy/);
  assert.ok((chunks[0]?.wordCount ?? 0) > 0);
  assert.ok((chunks[0]?.wordCount ?? 0) <= 400);
  const responsibilities = chunks.find((chunk) => chunk.section?.includes("Responsibilities"));
  assert.equal(responsibilities?.pageStart, 2);
  assert.match(responsibilities?.embedText ?? "", /Section: Safety Footwear Policy > Responsibilities/);
});

test("PDF chunks stay within the word limit even when a sentence or overlap is too long", () => {
  const sentence = (label: string, count: number) => label + " word".repeat(count - 1) + ".";
  for (const text of [
    sentence("Intro", 3) + " " + sentence("Long", 650) + " End.",
    sentence("First", 250) + " " + sentence("Second", 220),
    sentence("Short", 150) + " " + sentence("Second", 280),
  ]) {
    const chunks = chunkBySentences(text);
    assert.ok(chunks.every((chunk) => chunk.split(" ").length <= 400));
    assert.equal(chunks.join(" "), text);
  }
  const sentences = "One two. Three four. Five six. Seven eight.";
  assert.equal(chunkBySentences(sentences, 4, 5, 0).join(" "), sentences);
});

test("sentence chunker overlaps one sentence and keeps short sections whole", () => {
  const short = "Employees shall wear approved shoes. Managers shall verify the purchase.";
  assert.deepEqual(chunkBySentences(short, 300, 400, 1), [short]);

  const sentences = Array.from({ length: 80 }, (_, i) => `Sentence ${i} is a complete thought about footwear.`);
  const parts = chunkBySentences(sentences.join(" "), 30, 40, 1);
  assert.ok(parts.length > 2);
  const firstWords = parts[0]?.split(/\s+/).length ?? 0;
  assert.ok(firstWords >= 20 && firstWords <= 45);
  const firstTail = parts[0]?.split(/(?<=[.!?])\s+/).at(-1);
  assert.ok(firstTail && parts[1]?.startsWith(firstTail));
});

test("buildIngestPreview returns side-by-side fields for markdown files", async () => {
  const result = await buildIngestPreview({
    files: [{ fileName: "policy.md", bytes: Buffer.from("# Returns\n\nWithin 30 days.\n", "utf8") }],
  });
  assert.equal(result.totalChunks >= 1, true);
  assert.ok(result.embedModel);
  assert.equal(result.documents.length, 1);
  assert.match(result.documents[0]!.currentText, /Returns/);
  assert.ok(result.documents[0]!.chunks[0]!.embedText.length > 0);
  assert.ok(result.documents[0]!.pipeline.some((step) => /embed/i.test(step)));
});
