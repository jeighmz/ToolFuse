import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { analyzeDocs, refreshCatalog } from "./refresh.js";
import { parts } from "./test-fixtures.ts";
import type { Catalog } from "./types.js";

const fetchedAt = "2026-12-02T15:00:00.000Z";
const liveKey = parts("sk_", "live_", "abcdefghijklmnop");
const databaseUrl = parts("postgres", "://", "admin", ":", "super", "secret", "password", "@", "db.internal:5432/app");

const catalog: Catalog = {
  version: 1,
  bundles: [],
  services: [],
  providers: [
    {
      id: "stripe",
      label: "Stripe",
      hint: "cards and invoices",
      group: "software",
      docsUrl: "https://docs.stripe.com/keys",
      credentialHint: "Dashboard → Developers → API keys.",
      docMarkers: ["secret key"],
      auth: { type: "oauth", note: "unused" },
    },
    {
      id: "postgres",
      label: "Postgres",
      hint: "records",
      group: "database",
      docsUrl: "https://www.postgresql.org/docs/current/libpq-connect.html",
      credentialHint: "Database URL.",
      docMarkers: ["connection string"],
      auth: { type: "oauth", note: "unused" },
    },
  ],
};

test("analyzeDocs confirms markers and drops secret-like scraps", () => {
  const result = analyzeDocs({
    providerId: "stripe",
    url: "https://docs.stripe.com/keys",
    httpStatus: 200,
    html: `<title>API keys</title><p>Use a secret key such as ${liveKey}. The URL ${databaseUrl} is an example. Set STRIPE_SECRET_KEY before calling the API. ${"context ".repeat(80)}</p>`,
    markers: ["secret key"],
    fetchedAt,
  });
  const saved = JSON.stringify(result);
  assert.equal(saved.includes(liveKey), false);
  assert.equal(saved.includes(parts("super", "secret", "password")), false);
  assert.equal(saved.includes(databaseUrl), false);
  assert.equal(result.status, "confirmed");
  assert.ok(result.envNames.includes("STRIPE_SECRET_KEY"));
  assert.ok(result.schemes.includes("postgres"));
  assert.match(result.note, /secret key/);
});

test("analyzeDocs reports drift, thin pages, errors, and bot walls", () => {
  const drift = analyzeDocs({
    providerId: "stripe",
    url: "https://docs.stripe.com/keys",
    httpStatus: 200,
    html: `<title>Moved</title><p>${"navigation ".repeat(80)}</p>`,
    markers: ["secret key"],
    fetchedAt,
  });
  assert.equal(drift.status, "drift");
  assert.deepEqual(drift.missingMarkers, ["secret key"]);

  const thin = analyzeDocs({
    providerId: "stripe",
    url: "https://docs.stripe.com/keys",
    httpStatus: 200,
    html: "<title>Keys</title><div id=\"root\"></div>",
    markers: ["secret key"],
    fetchedAt,
  });
  assert.equal(thin.status, "inconclusive");

  const missing = analyzeDocs({
    providerId: "stripe",
    url: "https://docs.stripe.com/keys",
    httpStatus: 404,
    html: "<title>Not found</title>",
    markers: ["secret key"],
    fetchedAt,
  });
  assert.equal(missing.status, "unreachable");
  assert.match(missing.note, /HTTP 404/);

  const bot = analyzeDocs({
    providerId: "stripe",
    url: "https://docs.stripe.com/keys",
    httpStatus: 200,
    html: `<title>Just a moment...</title><p>AWS_SECRET_ACCESS_KEY ${liveKey} ${"x".repeat(800)}</p>`,
    markers: ["secret key"],
    fetchedAt,
  });
  assert.equal(bot.status, "inconclusive");
  assert.deepEqual(bot.envNames, []);
  assert.equal(JSON.stringify(bot).includes(liveKey), false);
  assert.equal(JSON.stringify(bot).includes("AWS_SECRET_ACCESS_KEY"), false);
});

test("refresh writes a scrubbed report and can update one provider", async () => {
  const cwd = await mkdtemp(path.join(process.cwd(), ".test-tmp-"));
  try {
    const pages: Record<string, string> = {
      "https://docs.stripe.com/keys": `<title>API keys</title><p>Create a secret key ${liveKey}. STRIPE_SECRET_KEY ${"pad ".repeat(40)}</p>`,
      "https://www.postgresql.org/docs/current/libpq-connect.html": `<title>libpq</title><p>A connection string looks like ${databaseUrl}. DATABASE_URL ${"pad ".repeat(40)}</p>`,
    };
    const first = await refreshCatalog({
      catalog,
      cwd,
      now: () => new Date(fetchedAt),
      fetcher: async (url) => ({ status: 200, html: pages[url] ?? "<title>missing</title>" }),
    });
    assert.equal(first.report.results.length, 2);
    const stripe = first.report.results.find((result) => result.providerId === "stripe");
    const postgres = first.report.results.find((result) => result.providerId === "postgres");
    assert.equal(stripe?.status, "confirmed");
    assert.equal(postgres?.status, "confirmed");
    assert.ok(postgres?.schemes.includes("postgres"));

    const saved = await readFile(path.join(cwd, ".tfai", "catalog-refresh.json"), "utf8");
    assert.equal(saved.includes(liveKey), false);
    assert.equal(saved.includes(parts("super", "secret", "password")), false);
    assert.equal(saved.includes(databaseUrl), false);

    const second = await refreshCatalog({
      catalog,
      cwd,
      providerId: "stripe",
      now: () => new Date("2026-12-03T00:00:00.000Z"),
      fetcher: async () => ({ status: 200, html: `<title>Changed</title><p>${"words ".repeat(120)}</p>` }),
    });
    assert.equal(second.fetched.length, 1);
    assert.equal(second.fetched[0]?.status, "drift");
    assert.equal(second.report.results.find((result) => result.providerId === "postgres")?.status, "confirmed");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
