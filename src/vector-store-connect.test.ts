import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  connectInputToElasticsearchConfig,
  connectVectorStoreFromInput,
  disconnectVectorStore,
} from "./vector-store-connect.js";
import { loadVectorStoreFile } from "./vector-store-config.js";
import { resolveActiveVectorStore } from "./vector-store-registry.js";

test("connectInputToElasticsearchConfig maps form fields", () => {
  const config = connectInputToElasticsearchConfig({
    kind: "elasticsearch",
    host: "localhost",
    port: "9200",
    indexName: "kb",
    authType: "apiKey",
    apiKey: "abc",
    tls: "true",
  });
  assert.equal(config.index, "kb");
  assert.equal(config.tls, true);
  assert.deepEqual(config.auth, { type: "apiKey", apiKey: "abc" });
});

test("connectInputToElasticsearchConfig rejects non-elasticsearch kinds", () => {
  assert.throws(
    () => connectInputToElasticsearchConfig({ kind: "pinecone", host: "x", port: 1, index: "y" }),
    /Expected elasticsearch/i,
  );
});

test("connectVectorStoreFromInput switches to local without elasticsearch fields", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-vs-local-save-"));
  try {
    await connectVectorStoreFromInput(
      cwd,
      {
        kind: "elasticsearch",
        host: "127.0.0.1",
        port: 9200,
        index: "docs",
        authType: "none",
      },
      { ping: false },
    );
    const local = await connectVectorStoreFromInput(cwd, { kind: "local", path: ".tfai/rag/index.json" });
    assert.equal(local.kind, "local");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("connectVectorStoreFromInput can skip ping and activate elasticsearch in registry", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-vs-connect-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  const prevHost = process.env.TFAI_ES_HOST;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    delete process.env.TFAI_ES_HOST;
    const info = await connectVectorStoreFromInput(
      cwd,
      {
        host: "10.0.0.8",
        port: 9200,
        index: "company-docs",
        authType: "none",
      },
      { ping: false },
    );
    assert.equal(info.kind, "elasticsearch");
    assert.equal(info.endpoint, "http://10.0.0.8:9200");

    const file = await loadVectorStoreFile(cwd);
    assert.equal(file?.active, "elasticsearch");

    const store = await resolveActiveVectorStore({ cwd });
    assert.equal(store.kind, "elasticsearch");
    assert.equal(store.describe().indexName, "company-docs");

    const local = await disconnectVectorStore(cwd);
    assert.equal(local.kind, "local");
    const again = await resolveActiveVectorStore({ cwd });
    assert.equal(again.kind, "local");
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    if (prevHost === undefined) delete process.env.TFAI_ES_HOST;
    else process.env.TFAI_ES_HOST = prevHost;
    await rm(cwd, { recursive: true, force: true });
  }
});
