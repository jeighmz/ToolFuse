import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  clearRemoteVectorStore,
  elasticsearchConfigFromEnv,
  loadVectorStoreFile,
  parseElasticsearchConfig,
  publicInfoForElasticsearch,
  redactConnectPayload,
  listRegisteredVectorStores,
  resolveVectorStoreSelection,
  resolveVectorStoreSelectionForKind,
  saveElasticsearchConnection,
  savePineconeConnection,
  vectorStoreConfigPath,
} from "./vector-store-config.js";

test("parseElasticsearchConfig accepts flat apiKey fields", () => {
  const config = parseElasticsearchConfig({
    host: "es.example.com",
    port: "9200",
    index: "docs",
    apiKey: "secret-key",
    tls: true,
  });
  assert.equal(config.kind, "elasticsearch");
  assert.equal(config.host, "es.example.com");
  assert.equal(config.port, 9200);
  assert.equal(config.index, "docs");
  assert.equal(config.tls, true);
  assert.deepEqual(config.auth, { type: "apiKey", apiKey: "secret-key" });
});

test("parseElasticsearchConfig rejects bad ports and missing index", () => {
  assert.throws(() => parseElasticsearchConfig({ host: "localhost", port: 0, index: "x" }), /port/i);
  assert.throws(() => parseElasticsearchConfig({ host: "localhost", port: 9200 }), /index/i);
});

test("saveElasticsearchConnection writes mode 600 and clears active with disconnect", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-vs-"));
  try {
    const info = await saveElasticsearchConnection(cwd, {
      kind: "elasticsearch",
      host: "127.0.0.1",
      port: 9200,
      index: "passages",
      auth: { type: "basic", username: "elastic", password: "changeme" },
    });
    assert.equal(info.kind, "elasticsearch");
    assert.equal(info.endpoint, "http://127.0.0.1:9200");
    assert.equal(info.indexName, "passages");
    assert.equal(info.authMode, "basic");
    assert.equal(info.active, true);

    const filePath = vectorStoreConfigPath(cwd);
    const raw = await readFile(filePath, "utf8");
    assert.match(raw, /"active": "elasticsearch"/);
    assert.match(raw, /changeme/);
    const mode = statSync(filePath).mode & 0o777;
    assert.equal(mode, 0o600);

    const file = await loadVectorStoreFile(cwd);
    assert.ok(file);
    assert.equal(file.active, "elasticsearch");

    const local = await clearRemoteVectorStore(cwd);
    assert.equal(local.kind, "local");
    const after = await loadVectorStoreFile(cwd);
    assert.equal(after?.active, null);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("env overlays secrets onto file config and can activate elasticsearch", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-vs-env-"));
  const prev = {
    kind: process.env.TFAI_VECTOR_STORE_KIND,
    host: process.env.TFAI_ES_HOST,
    port: process.env.TFAI_ES_PORT,
    index: process.env.TFAI_ES_INDEX,
    apiKey: process.env.TFAI_ES_API_KEY,
  };
  try {
    await saveElasticsearchConnection(cwd, {
      kind: "elasticsearch",
      host: "file-host",
      port: 9200,
      index: "file-index",
      auth: { type: "none" },
    });
    await clearRemoteVectorStore(cwd);

    process.env.TFAI_VECTOR_STORE_KIND = "elasticsearch";
    process.env.TFAI_ES_HOST = "env-host";
    process.env.TFAI_ES_PORT = "9243";
    process.env.TFAI_ES_INDEX = "env-index";
    process.env.TFAI_ES_API_KEY = "env-secret";

    const fromEnv = elasticsearchConfigFromEnv(null);
    assert.ok(fromEnv);
    assert.equal(fromEnv.host, "env-host");
    assert.equal(fromEnv.port, 9243);
    assert.deepEqual(fromEnv.auth, { type: "apiKey", apiKey: "env-secret" });

    const selection = await resolveVectorStoreSelection(cwd);
    assert.equal(selection.kind, "elasticsearch");
    if (selection.kind === "elasticsearch") {
      assert.equal(selection.config.host, "env-host");
      assert.equal(selection.info.authMode, "apiKey");
      assert.doesNotMatch(JSON.stringify(selection.info), /env-secret/);
    }
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      const envKey =
        key === "kind"
          ? "TFAI_VECTOR_STORE_KIND"
          : key === "host"
            ? "TFAI_ES_HOST"
            : key === "port"
              ? "TFAI_ES_PORT"
              : key === "index"
                ? "TFAI_ES_INDEX"
                : "TFAI_ES_API_KEY";
      if (value === undefined) delete process.env[envKey];
      else process.env[envKey] = value;
    }
    await rm(cwd, { recursive: true, force: true });
  }
});

test("publicInfo and redact never expose secrets", () => {
  const info = publicInfoForElasticsearch(
    {
      kind: "elasticsearch",
      host: "localhost",
      port: 9200,
      index: "docs",
      auth: { type: "apiKey", apiKey: "super-secret" },
    },
    true,
  );
  assert.equal(info.authMode, "apiKey");
  assert.equal(JSON.stringify(info).includes("super-secret"), false);

  const redacted = redactConnectPayload({
    host: "localhost",
    apiKey: "super-secret",
    auth: { type: "basic", username: "u", password: "p" },
  });
  assert.equal(redacted.apiKey, "••••••••");
  assert.equal((redacted.auth as { password: string }).password, "••••••••");
});

test("resolveVectorStoreSelection defaults to local", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-vs-local-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  const prevHost = process.env.TFAI_ES_HOST;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    delete process.env.TFAI_ES_HOST;
    const selection = await resolveVectorStoreSelection(cwd);
    assert.equal(selection.kind, "local");
    assert.equal(selection.info.endpoint, ".tfai/rag/index.json");
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    if (prevHost === undefined) delete process.env.TFAI_ES_HOST;
    else process.env.TFAI_ES_HOST = prevHost;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("listRegisteredVectorStores includes local plus configured remotes", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-vs-list-"));
  const prevKind = process.env.TFAI_VECTOR_STORE_KIND;
  try {
    delete process.env.TFAI_VECTOR_STORE_KIND;
    await saveElasticsearchConnection(cwd, {
      kind: "elasticsearch",
      host: "127.0.0.1",
      port: 9200,
      index: "docs",
      auth: { type: "none" },
    });
    await savePineconeConnection(cwd, {
      kind: "pinecone",
      apiKey: "pcsk",
      host: "idx.svc.pinecone.io",
      index: "company",
    });
    const listed = await listRegisteredVectorStores(cwd);
    assert.deepEqual(
      listed.map((entry) => entry.kind).sort(),
      ["elasticsearch", "local", "pinecone"],
    );
    const pine = await resolveVectorStoreSelectionForKind(cwd, "pinecone");
    assert.equal(pine.kind, "pinecone");
    await assert.rejects(() => resolveVectorStoreSelectionForKind(cwd, "weaviate"), /not registered/i);
  } finally {
    if (prevKind === undefined) delete process.env.TFAI_VECTOR_STORE_KIND;
    else process.env.TFAI_VECTOR_STORE_KIND = prevKind;
    await rm(cwd, { recursive: true, force: true });
  }
});
