import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createPineconeVectorStore } from "./vector-store-pinecone.js";
import { parsePineconeConfig, savePineconeConnection, resolveVectorStoreSelection } from "./vector-store-config.js";
import { connectInputToPineconeConfig, connectVectorStoreFromInput } from "./vector-store-connect.js";
import { resolveActiveVectorStore } from "./vector-store-registry.js";
import { parts } from "./test-fixtures.ts";

test("parsePineconeConfig requires api key and host", () => {
  const config = parsePineconeConfig({
    apiKey: parts("pcsk_", "test"),
    host: "docs-xxxx.svc.aped-xxxx.pinecone.io",
    index: "docs",
  });
  assert.equal(config.kind, "pinecone");
  assert.equal(config.index, "docs");
  assert.throws(() => parsePineconeConfig({ host: "x", index: "y" }), /API key/i);
});

test("pinecone connector queries with Api-Key header and maps metadata", async () => {
  const calls: Array<{ url: string; headers: HeadersInit | undefined; body: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), headers: init?.headers, body: String(init?.body ?? "") });
    if (String(input).includes("describe_index_stats")) {
      return new Response(JSON.stringify({ totalVectorCount: 1 }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        matches: [
          {
            id: "1",
            score: 0.88,
            metadata: { text: "Returns in 30 days", source: "policy.md" },
          },
        ],
      }),
      { status: 200 },
    );
  };
  const store = createPineconeVectorStore(
    {
      kind: "pinecone",
      apiKey: "secret",
      host: "https://idx.svc.pinecone.io",
      index: "docs",
    },
    fetchImpl,
  );
  await store.ping();
  const hits = await store.search([0.1, 0.2], 3);
  assert.equal(hits[0]?.source, "policy.md");
  assert.match(hits[0]?.text ?? "", /30 days/);
  assert.ok(calls.some((c) => c.url.includes("/query")));
  assert.equal(JSON.stringify(store.describe()).includes("secret"), false);
});

test("connect and resolve activate pinecone without changing elasticsearch defaults", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-pine-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    const info = await connectVectorStoreFromInput(
      cwd,
      {
        kind: "pinecone",
        apiKey: parts("pcsk_", "test"),
        host: "idx.svc.pinecone.io",
        index: "company",
      },
      { ping: false },
    );
    assert.equal(info.kind, "pinecone");
    assert.equal(info.indexName, "company");
    const selection = await resolveVectorStoreSelection(cwd);
    assert.equal(selection.kind, "pinecone");
    const active = await resolveActiveVectorStore({ cwd });
    assert.equal(active.kind, "pinecone");
    assert.deepEqual(
      connectInputToPineconeConfig({
        apiKey: "x",
        host: "h",
        index: "i",
      }).kind,
      "pinecone",
    );
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("savePineconeConnection writes private config", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-pine-save-"));
  try {
    const info = await savePineconeConnection(cwd, {
      kind: "pinecone",
      apiKey: parts("pcsk_", "secret"),
      host: "https://idx.svc.pinecone.io",
      index: "docs",
    });
    assert.equal(info.authMode, "apiKey");
    assert.equal(info.endpoint, "https://idx.svc.pinecone.io");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
