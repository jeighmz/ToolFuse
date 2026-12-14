import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWeaviateVectorStore } from "./vector-store-weaviate.js";
import { parseWeaviateConfig, saveWeaviateConnection, resolveVectorStoreSelection } from "./vector-store-config.js";
import { connectInputToWeaviateConfig, connectVectorStoreFromInput } from "./vector-store-connect.js";
import { resolveActiveVectorStore } from "./vector-store-registry.js";

test("parseWeaviateConfig accepts url, optional api key, and collection", () => {
  const config = parseWeaviateConfig({
    url: "https://demo.weaviate.cloud",
    apiKey: "wv_key",
    collection: "Document",
  });
  assert.equal(config.kind, "weaviate");
  assert.equal(config.collection, "Document");
  const anon = parseWeaviateConfig({ host: "http://localhost:8080", className: "Chunk" });
  assert.equal(anon.apiKey, undefined);
  assert.equal(anon.collection, "Chunk");
  assert.throws(() => parseWeaviateConfig({ url: "https://x" }), /collection/i);
});

test("weaviate connector pings ready/schema and searches via GraphQL nearVector", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/.well-known/ready")) return new Response("", { status: 200 });
    if (url.includes("/v1/schema")) {
      return new Response(JSON.stringify({ classes: [{ class: "Document" }] }), { status: 200 });
    }
    if (url.includes("/v1/graphql")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      assert.match(body.query ?? "", /nearVector/);
      assert.match(body.query ?? "", /Document/);
      return new Response(
        JSON.stringify({
          data: {
            Get: {
              Document: [
                {
                  text: "Open 9 to 5",
                  source: "hours.md",
                  _additional: { id: "abc", distance: 0.2 },
                },
              ],
            },
          },
        }),
        { status: 200 },
      );
    }
    return new Response("missing", { status: 404 });
  };
  const store = createWeaviateVectorStore(
    {
      kind: "weaviate",
      url: "https://demo.weaviate.cloud",
      apiKey: "secret",
      collection: "Document",
    },
    fetchImpl,
  );
  await store.ping();
  const hits = await store.search([0.1, 0.2, 0.3], 2);
  assert.equal(hits[0]?.source, "hours.md");
  assert.equal(hits[0]?.score, 0.8);
  assert.equal(JSON.stringify(store.describe()).includes("secret"), false);
});

test("connect and resolve activate weaviate", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-weav-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    const info = await connectVectorStoreFromInput(
      cwd,
      {
        kind: "weaviate",
        url: "http://127.0.0.1:8080",
        collection: "Chunk",
      },
      { ping: false },
    );
    assert.equal(info.kind, "weaviate");
    assert.equal(info.authMode, "none");
    assert.equal(info.indexName, "Chunk");
    const selection = await resolveVectorStoreSelection(cwd);
    assert.equal(selection.kind, "weaviate");
    const active = await resolveActiveVectorStore({ cwd });
    assert.equal(active.kind, "weaviate");
    assert.equal(
      connectInputToWeaviateConfig({ url: "https://x", collection: "Y", apiKey: "k" }).apiKey,
      "k",
    );
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("saveWeaviateConnection stores collection endpoint publicly without key", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-weav-save-"));
  try {
    const info = await saveWeaviateConnection(cwd, {
      kind: "weaviate",
      url: "https://demo.weaviate.cloud",
      apiKey: "hidden",
      collection: "Doc",
    });
    assert.equal(info.endpoint, "https://demo.weaviate.cloud");
    assert.equal(info.authMode, "apiKey");
    assert.equal(JSON.stringify(info).includes("hidden"), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
