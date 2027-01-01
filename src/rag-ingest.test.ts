import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chunkText } from "./rag-chunk.js";
import {
  extractPdfText,
  fetchDocumentFromUrl,
  htmlToText,
  parseDocumentBytes,
} from "./rag-ingest-parse.js";
import { ingestDocumentsToActiveElasticsearch } from "./rag-ingest-es.js";
import { saveElasticsearchConnection } from "./vector-store-config.js";
import { indexDocumentsToElasticsearch } from "./vector-store-elasticsearch.js";
import type { ChatMessage, OllamaClient } from "./rag-ollama.js";

function fakeEmbed(text: string): number[] {
  const dim = 8;
  const v = Array.from({ length: dim }, () => 0);
  for (let i = 0; i < text.length; i += 1) {
    const idx = text.charCodeAt(i) % dim;
    v[idx] = (v[idx] ?? 0) + 1;
  }
  return v;
}

function mockOllama(): OllamaClient {
  return {
    baseUrl: "http://127.0.0.1:11434",
    ping: async () => undefined,
    ensureModels: async () => undefined,
    listModels: async () => ["nomic-embed-text"],
    embed: async (_model: string, text: string) => fakeEmbed(text),
    chat: async (_model: string, _messages: ChatMessage[]) => "unused",
  } as OllamaClient;
}

test("parseDocumentBytes handles markdown and rejects unsupported formats", () => {
  const doc = parseDocumentBytes("policy.md", Buffer.from("Returns within 30 days.\n", "utf8"));
  assert.equal(doc.format, "md");
  assert.match(doc.text, /30 days/);

  assert.throws(
    () => parseDocumentBytes("photo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47])),
    /Unsupported document type/i,
  );
});

test("htmlToText strips tags", () => {
  assert.match(htmlToText("<p>Hello <b>world</b></p>"), /Hello world/);
});

test("extractPdfText reads simple text operators and rejects non-pdf", () => {
  const pdf = Buffer.from(
    "%PDF-1.4\n1 0 obj<<>>endobj\nBT /F1 12 Tf (Return window is 30 days) Tj ET\n%%EOF\n",
    "latin1",
  );
  assert.match(extractPdfText(pdf), /30 days/);
  assert.throws(() => extractPdfText(Buffer.from("not a pdf")), /not look like a PDF/i);
});

test("extractPdfText joins kerning into words and emits markdown", () => {
  const stream = [
    "BT",
    "/TT0 14 Tf",
    "100 500 Td",
    "[(SAFETY FO)9 (OTWEA)8 (R P)5 (OL)5 (ICY)]TJ",
    "ET",
    "BT",
    "/TT2 12 Tf",
    "50 480 Td",
    "[(T)-8 (h)6 (e) ( ) (NY)(S) ( ) (Dep)(a)(rt)(m)(e)(n)(t )(o)(f) ( T)(ran)(s)(p)(o)(rta)(ti)(o)(n) ( )(req)(u)(i)(res )(sa)(f)(e)(ty) ( f)(o)(o)(tw)(e)(a)(r.)]TJ",
    "ET",
  ].join("\n");
  const compressed = deflateSync(Buffer.from(stream, "latin1"));
  const pdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
      "latin1",
    ),
    compressed,
    Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1"),
  ]);
  const text = extractPdfText(pdf);
  assert.match(text, /SAFETY FOOTWEAR POLICY/);
  assert.doesNotMatch(text, /FO OTWEA/);
  assert.match(text, /Department of Transportation requires safety footwear/);
});

test("extractPdfText recognizes PDF whitespace and hex strings before text operators", () => {
  for (const operator of [
    "(Return policy)\nTj",
    "[(Return policy)]\t TJ",
    "<52657475726e20706f6c696379> Tj",
    "(Return policy) '",
    '0 0 (Return policy) "',
  ]) {
    const compressed = deflateSync(Buffer.from(`BT /F1 12 Tf ${operator} ET`));
    const pdf = Buffer.concat([
      Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`),
      compressed,
      Buffer.from("\nendstream\nendobj\n%%EOF\n"),
    ]);
    assert.match(extractPdfText(pdf), /Return policy/);
  }
});

test("extractPdfText inflates FlateDecode streams before scanning", () => {
  const content = Buffer.from("BT /F1 12 Tf (Return window is 30 days) Tj ET\n", "latin1");
  const compressed = deflateSync(content);
  const pdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
      "latin1",
    ),
    compressed,
    Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1"),
  ]);
  assert.equal(pdf.includes(Buffer.from("(Return window")), false);
  assert.match(extractPdfText(pdf), /30 days/);
});

test("chunking produces overlapping passages for long text", () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} about store policy.`).join(" ");
  const chunks = chunkText("policy.md", text, { size: 120, overlap: 20 });
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.text.length > 0));
});

test("fetchDocumentFromUrl parses fetched markdown", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response("# Hours\nOpen 9 to 5.\n", {
      status: 200,
      headers: { "content-type": "text/markdown" },
    });
  const doc = await fetchDocumentFromUrl("https://example.com/hours.md", fetchImpl);
  assert.match(doc.text, /Open 9 to 5/);
  assert.equal(doc.format, "md");
});

test("URLs without a known extension use their media type for structured ingestion", async () => {
  for (const [type, format] of [
    ["application/json; charset=utf-8", "json"],
    ["application/vnd.api+json", "json"],
    ["text/csv", "csv"],
    ["text/markdown", "md"],
  ] as const) {
    const doc = await fetchDocumentFromUrl("https://example.com/export?version=2", async () =>
      new Response("content", { headers: { "content-type": type } }),
    );
    assert.equal(doc.format, format);
  }
  assert.equal(parseDocumentBytes("export.php", Buffer.from("{}"), { contentType: "application/json" }).format, "json");
  assert.equal(parseDocumentBytes("data.csv", Buffer.from("a,b"), { contentType: "text/plain" }).format, "csv");
});

test("fetchDocumentFromUrl fails clearly on bad status", async () => {
  const fetchImpl: typeof fetch = async () => new Response("missing", { status: 404 });
  await assert.rejects(
    () => fetchDocumentFromUrl("https://example.com/missing.md", fetchImpl),
    /failed \(404\)/i,
  );
});

test("indexDocumentsToElasticsearch posts bulk NDJSON", async () => {
  let body = "";
  const fetchImpl: typeof fetch = async (_input, init) => {
    body = String(init?.body ?? "");
    return new Response(JSON.stringify({ errors: false, items: [] }), { status: 200 });
  };
  const count = await indexDocumentsToElasticsearch(
    {
      kind: "elasticsearch",
      host: "127.0.0.1",
      port: 9200,
      index: "docs",
      auth: { type: "none" },
    },
    [{ id: "a#0", source: "a.md", text: "hello", embedding: [0.1, 0.2] }],
    fetchImpl,
  );
  assert.equal(count, 1);
  assert.match(body, /"index":\{"_index":"docs"/);
  assert.match(body, /"text":"hello"/);
});

test("ingestDocumentsToActiveElasticsearch embeds and indexes through Elasticsearch", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-ingest-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  const prevHost = process.env.TFAI_ES_HOST;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    delete process.env.TFAI_ES_HOST;
    await saveElasticsearchConnection(cwd, {
      kind: "elasticsearch",
      host: "127.0.0.1",
      port: 9200,
      index: "company-docs",
      auth: { type: "none" },
    });

    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/")) return new Response("{}", { status: 200 });
      if (url.includes("/company-docs")) return new Response("", { status: 200 });
      if (url.includes("/_bulk")) {
        return new Response(JSON.stringify({ errors: false, items: [] }), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    };

    const result = await ingestDocumentsToActiveElasticsearch({
      cwd,
      files: [{ fileName: "returns.md", bytes: Buffer.from("Unworn boots may be returned in 30 days.\n", "utf8") }],
      client: mockOllama(),
      fetchImpl,
    });

    assert.equal(result.indexName, "company-docs");
    assert.ok(result.chunkCount >= 1);
    assert.equal(result.indexed, result.chunkCount);
    assert.ok(calls.some((c) => c.includes("/_bulk")));
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    if (prevHost === undefined) delete process.env.TFAI_ES_HOST;
    else process.env.TFAI_ES_HOST = prevHost;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("ingest requires an active Elasticsearch store", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-ingest-local-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  const prevHost = process.env.TFAI_ES_HOST;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    delete process.env.TFAI_ES_HOST;
    await assert.rejects(
      () =>
        ingestDocumentsToActiveElasticsearch({
          cwd,
          files: [{ fileName: "a.md", bytes: Buffer.from("hi", "utf8") }],
          client: mockOllama(),
        }),
      /active Elasticsearch/i,
    );
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    if (prevHost === undefined) delete process.env.TFAI_ES_HOST;
    else process.env.TFAI_ES_HOST = prevHost;
    await rm(cwd, { recursive: true, force: true });
  }
});
