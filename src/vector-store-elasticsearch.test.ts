import assert from "node:assert/strict";
import test from "node:test";
import { createElasticsearchVectorStore } from "./vector-store-elasticsearch.js";
import type { ElasticsearchStoreConfig } from "./vector-store.js";

const baseConfig: ElasticsearchStoreConfig = {
  kind: "elasticsearch",
  host: "127.0.0.1",
  port: 9200,
  index: "docs",
  auth: { type: "apiKey", apiKey: "test-key" },
  vectorField: "embedding",
  textField: "text",
  sourceField: "source",
};

test("elasticsearch connector describes public info without secrets", () => {
  const store = createElasticsearchVectorStore(baseConfig, async () => new Response("{}"));
  const info = store.describe();
  assert.equal(info.kind, "elasticsearch");
  assert.equal(info.endpoint, "http://127.0.0.1:9200");
  assert.equal(info.indexName, "docs");
  assert.equal(info.authMode, "apiKey");
  assert.equal(JSON.stringify(info).includes("test-key"), false);
});

test("elasticsearch ping checks cluster and index", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/")) return new Response('{"tagline":"You Know, for Search"}', { status: 200 });
    if (url.includes("/docs")) return new Response("", { status: 200 });
    return new Response("missing", { status: 404 });
  };
  const store = createElasticsearchVectorStore(baseConfig, fetchImpl);
  await store.ping();
  assert.ok(calls.some((c) => c.startsWith("GET http://127.0.0.1:9200/")));
  assert.ok(calls.some((c) => c.includes("/docs")));
});

test("elasticsearch search uses knn and maps hits", async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { knn?: unknown };
    assert.ok(body.knn);
    return new Response(
      JSON.stringify({
        hits: {
          hits: [
            {
              _id: "1",
              _score: 0.91,
              _source: { text: "Returns within 30 days.", source: "policy.md" },
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const store = createElasticsearchVectorStore(baseConfig, fetchImpl);
  const hits = await store.search([0.1, 0.2, 0.3], 3);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.source, "policy.md");
  assert.match(hits[0]?.text ?? "", /30 days/);
  assert.equal(hits[0]?.score, 0.91);
});

test("elasticsearch search falls back to script_score on knn 400", async () => {
  let stage = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    stage += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (stage === 1) {
      assert.ok(body.knn);
      return new Response("knn unsupported", { status: 400 });
    }
    assert.ok((body.query as { script_score?: unknown })?.script_score);
    return new Response(
      JSON.stringify({
        hits: {
          hits: [{ _id: "2", _score: 1.4, _source: { text: "Open 9 to 5", source: "hours.md" } }],
        },
      }),
      { status: 200 },
    );
  };
  const store = createElasticsearchVectorStore(baseConfig, fetchImpl);
  const hits = await store.search([1, 0, 0], 2);
  assert.equal(hits[0]?.source, "hours.md");
});

test("elasticsearch ping fails clearly when cluster is down", async () => {
  const fetchImpl: typeof fetch = async () => {
    throw new Error("ECONNREFUSED");
  };
  const store = createElasticsearchVectorStore(baseConfig, fetchImpl);
  await assert.rejects(() => store.ping(), /Could not reach Elasticsearch/i);
});
