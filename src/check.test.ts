import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { renderTestReport, runTests } from "./check.js";
import { saveTestReport } from "./store.js";
import { parts } from "./test-fixtures.ts";
import type { Catalog, Workspace } from "./types.js";

const secret = parts("sk_", "live_", "checkredactionvalue123");
const databaseUrl = parts("postgres", "://", "app", ":", "super", "secret", "password", "@", "localhost:5432/app");

const catalog: Catalog = {
  version: 1,
  bundles: [],
  providers: [
    {
      id: "postgres",
      label: "Postgres",
      hint: "records",
      group: "database",
      docsUrl: "https://example.com/postgres",
      credentialHint: "URL",
      docMarkers: ["connection string"],
      auth: { type: "fields", fields: [{ id: "connectionString", label: "Database URL", kind: "secret", hint: "url" }] },
    },
    {
      id: "stripe",
      label: "Stripe",
      hint: "cards",
      group: "software",
      docsUrl: "https://example.com/stripe",
      credentialHint: "key",
      docMarkers: ["secret key"],
      auth: { type: "fields", fields: [{ id: "secretKey", label: "Key", kind: "secret", hint: "key" }] },
    },
    {
      id: "google-calendar",
      label: "Google Calendar",
      hint: "appointments",
      group: "software",
      docsUrl: "https://example.com/calendar",
      credentialHint: "oauth",
      docMarkers: ["OAuth"],
      auth: { type: "oauth", note: "later" },
    },
  ],
  services: [
    {
      id: "rag",
      label: "Answer from your own records",
      hint: "RAG",
      needs: [{ label: "a database or a doc source", anyOf: ["postgres"] }],
    },
  ],
};

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    version: 1,
    name: "Northside Dental",
    businessType: "local-service",
    mode: "quick",
    createdAt: "2026-12-02T15:00:00.000Z",
    updatedAt: "2026-12-02T15:00:00.000Z",
    catalogVersion: 1,
    connectors: [
      {
        providerId: "postgres",
        status: "ready",
        fields: { connectionString: databaseUrl },
        formatOk: true,
      },
      {
        providerId: "stripe",
        status: "ready",
        fields: { secretKey: secret },
        formatOk: true,
      },
      { providerId: "google-calendar", status: "pending-oauth", fields: {}, formatOk: null },
    ],
    services: ["rag"],
    ...overrides,
  };
}

test("runTests checks live connectors and keeps secrets out of the report", async () => {
  const report = await runTests(workspace(), catalog, {
    now: () => new Date("2026-12-12T17:00:00.000Z"),
    checkPostgres: async () => undefined,
    fetch: async (url) => {
      assert.match(url, /api\.stripe\.com/);
      return {
        status: 200,
        ok: true,
        json: async () => ({ id: "acct_123" }),
        text: async () => "{}",
      };
    },
  });

  const postgres = report.connectors.find((row) => row.providerId === "postgres");
  const stripe = report.connectors.find((row) => row.providerId === "stripe");
  const calendar = report.connectors.find((row) => row.providerId === "google-calendar");
  const rag = report.services.find((row) => row.serviceId === "rag");
  assert.equal(postgres?.outcome, "pass");
  assert.equal(stripe?.outcome, "pass");
  assert.equal(calendar?.outcome, "pending");
  assert.equal(rag?.outcome, "pass");
  assert.match(rag?.detail ?? "", /later apply step/);

  const text = renderTestReport(report);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes(parts("super", "secret", "password")), false);
  assert.match(text, /Stripe {2,}Works/);
  assert.match(text, /Google Calendar {2,}Sign-in later/);

  const cwd = await mkdtemp(path.join(process.cwd(), ".test-tmp-"));
  try {
    await saveTestReport(cwd, report);
    const saved = await readFile(path.join(cwd, ".tfai", "test-report.json"), "utf8");
    assert.equal(saved.includes(secret), false);
    assert.equal(saved.includes(databaseUrl), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("failed Stripe key fails the connector in plain language", async () => {
  const report = await runTests(workspace(), catalog, {
    checkPostgres: async () => undefined,
    fetch: async () => ({
      status: 401,
      ok: false,
      json: async () => ({ error: { message: secret } }),
      text: async () => secret,
    }),
  });
  const stripe = report.connectors.find((row) => row.providerId === "stripe");
  assert.equal(stripe?.outcome, "fail");
  assert.equal(stripe?.summary, "Key refused");
  assert.equal(JSON.stringify(stripe).includes(secret), false);
});

test("broken database fails RAG with a connector message", async () => {
  const report = await runTests(workspace(), catalog, {
    checkPostgres: async () => {
      throw new Error(`password authentication failed for ${databaseUrl}`);
    },
    fetch: async () => ({
      status: 200,
      ok: true,
      json: async () => ({}),
      text: async () => "{}",
    }),
  });
  const postgres = report.connectors.find((row) => row.providerId === "postgres");
  const rag = report.services.find((row) => row.serviceId === "rag");
  assert.equal(postgres?.outcome, "fail");
  assert.equal(rag?.outcome, "fail");
  assert.match(rag?.detail ?? "", /Postgres/);
  assert.equal(JSON.stringify(report).includes(databaseUrl), false);
});

test("local-only SQLite RAG passes without any API key", async () => {
  const localCatalog: Catalog = {
    version: 1,
    bundles: [],
    providers: [
      {
        id: "sqlite",
        label: "SQLite",
        hint: "local file",
        group: "database",
        docsUrl: "https://example.com/sqlite",
        credentialHint: "file path",
        docMarkers: ["URI"],
        auth: {
          type: "fields",
          fields: [{ id: "filePath", label: "Database file", kind: "text", hint: "path" }],
        },
      },
      {
        id: "stripe",
        label: "Stripe",
        hint: "cards",
        group: "software",
        docsUrl: "https://example.com/stripe",
        credentialHint: "key",
        docMarkers: ["secret key"],
        auth: { type: "fields", fields: [{ id: "secretKey", label: "Key", kind: "secret", hint: "key" }] },
      },
      {
        id: "gmail",
        label: "Gmail",
        hint: "email",
        group: "software",
        docsUrl: "https://example.com/gmail",
        credentialHint: "oauth",
        docMarkers: ["OAuth"],
        auth: { type: "oauth", note: "later" },
      },
    ],
    services: [
      {
        id: "rag",
        label: "Answer from your own records",
        hint: "RAG",
        needs: [{ label: "a database or a doc source", anyOf: ["sqlite", "postgres"] }],
      },
      {
        id: "inbox-triage",
        label: "Inbox drafts",
        hint: "drafts",
        needs: [{ label: "an inbox", anyOf: ["gmail"] }],
      },
    ],
  };

  const report = await runTests(
    {
      version: 1,
      name: "Shoe Company",
      businessType: "retail",
      mode: "quick",
      createdAt: "2026-12-12T17:00:00.000Z",
      updatedAt: "2026-12-12T17:00:00.000Z",
      catalogVersion: 1,
      connectors: [
        { providerId: "sqlite", status: "skipped", fields: {}, formatOk: null },
        { providerId: "stripe", status: "skipped", fields: {}, formatOk: null },
        { providerId: "gmail", status: "pending-oauth", fields: {}, formatOk: null },
      ],
      services: ["rag", "inbox-triage"],
    },
    localCatalog,
    { now: () => new Date("2026-12-12T18:00:00.000Z") },
  );

  const sqlite = report.connectors.find((row) => row.providerId === "sqlite");
  const stripe = report.connectors.find((row) => row.providerId === "stripe");
  const rag = report.services.find((row) => row.serviceId === "rag");
  const inbox = report.services.find((row) => row.serviceId === "inbox-triage");

  assert.equal(sqlite?.outcome, "skip");
  assert.equal(sqlite?.summary, "Local · no key needed");
  assert.doesNotMatch(sqlite?.detail ?? "", /No key yet|SQLite key/i);
  assert.equal(stripe?.outcome, "skip");
  assert.equal(stripe?.summary, "No key yet");

  assert.equal(rag?.outcome, "pass");
  assert.match(rag?.detail ?? "", /No cloud API key is required/);
  assert.doesNotMatch(rag?.detail ?? "", /Still waiting on SQLite key/);

  assert.equal(inbox?.outcome, "fail");
  assert.match(inbox?.detail ?? "", /Gmail sign-in/);
});
