import assert from "node:assert/strict";
import test from "node:test";
import { assessDashboard, renderDashboard } from "./dashboard.js";
import { parts } from "./test-fixtures.ts";
import type { Catalog, Workspace } from "./types.js";

const catalog: Catalog = {
  version: 1,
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
  ],
  services: [
    {
      id: "rag",
      label: "Ask documents (RAG showcase)",
      hint: "Retained showcase: RAG",
      needs: [{ label: "a database or a doc source", anyOf: ["postgres"] }],
    },
  ],
  bundles: [
    {
      id: "rag",
      label: "Ask documents",
      useCase: "RAG",
      hint: "showcase: questions from your data",
      serviceIds: ["rag"],
    },
  ],
};

function workspace(ready = true): Workspace {
  return {
    version: 1,
    name: "Northside Dental",
    businessType: "local-service",
    mode: "quick",
    createdAt: "2026-12-02T15:00:00.000Z",
    updatedAt: "2026-12-02T15:00:00.000Z",
    catalogVersion: 1,
    connectors: ready
      ? [
          {
            providerId: "postgres",
            status: "ready",
            fields: { connectionString: parts("postgres", "://", "app", ":", "sec", "ret", "@", "localhost:5432/app") },
            formatOk: true,
          },
        ]
      : [],
    services: ["rag"],
  };
}

test("dashboard marks RAG ready when the data source is on file", () => {
  const views = assessDashboard(workspace(), catalog);
  assert.equal(views.length, 1);
  const rag = views.find((view) => view.id === "rag");
  assert.equal(rag?.ready, true);
  assert.equal(rag?.mark, "+");
  assert.equal(rag?.staged, true);
  assert.match(rag?.headline ?? "", /ready to stage/);

  const text = renderDashboard(workspace(), catalog);
  assert.equal(text.includes("secret"), false);
  assert.match(text, /RAG\s+Ask documents/);
  assert.match(text, /ready to stage/);
  assert.doesNotMatch(text, /Agents|Inbox help|Front desk/);
});

test("dashboard marks RAG waiting when the data source is missing", () => {
  const views = assessDashboard(workspace(false), catalog);
  const rag = views.find((view) => view.id === "rag");
  assert.equal(rag?.ready, false);
  assert.equal(rag?.mark, "~");
  assert.match(rag?.headline ?? "", /add Postgres/);
});
