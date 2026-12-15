import assert from "node:assert/strict";
import test from "node:test";
import { renderDashboardHtml } from "./dashboard-html.js";
import { parts } from "./test-fixtures.ts";
import type { Catalog, Workspace } from "./types.js";

const secret = parts("sk_", "live_", "dashboardhtmlsecret123");
const sqlitePath = "./samples/shoe-company/shoe-company.db";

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
      auth: { type: "fields", fields: [{ id: "connectionString", label: "URL", kind: "secret", hint: "url" }] },
    },
    {
      id: "sqlite",
      label: "SQLite",
      hint: "local file",
      group: "database",
      docsUrl: "https://example.com/sqlite",
      credentialHint: "path",
      docMarkers: ["URI"],
      auth: {
        type: "fields",
        fields: [{ id: "filePath", label: "Database file", kind: "text", hint: "path" }],
      },
    },
  ],
  services: [
    {
      id: "rag",
      label: "Answer from your own records",
      hint: "RAG",
      needs: [{ label: "a database or a doc source", anyOf: ["postgres", "sqlite"] }],
    },
  ],
};

const workspace: Workspace = {
  version: 1,
  name: "Northside Dental",
  businessType: "local-service",
  mode: "quick",
  createdAt: "2026-12-02T15:00:00.000Z",
  updatedAt: "2026-12-02T15:00:00.000Z",
  catalogVersion: 1,
  connectors: [
    {
      providerId: "sqlite",
      status: "ready",
      fields: { filePath: sqlitePath },
      formatOk: true,
    },
  ],
  services: ["rag"],
};

test("dashboard HTML shows workspaces without secrets", () => {
  const html = renderDashboardHtml(workspace, catalog);
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /<title>Northside Dental · ToolFuse<\/title>/);
  assert.match(html, /class="brand">.*ToolFuse<\/p>/);
  assert.match(html, /Ask documents/);
  assert.match(html, /data-showcase="rag"/);
  assert.match(html, /Data dashboard/);
  assert.match(html, /Account/);
  assert.match(html, /--orange:\s*#ff9900/);
  assert.doesNotMatch(html, /data-section="monitoring"/);
  assert.doesNotMatch(html, /class="metrics"/);
  assert.equal(html.includes(secret), false);
  assert.equal(html.includes("postgres://"), false);
  assert.equal(html.includes("research register"), false);
});

test("dashboard RAG section shows ask input without a SQLite path", () => {
  const html = renderDashboardHtml(workspace, catalog);
  assert.match(html, /data-panel="rag"/);
  assert.match(html, /id="rag-ask-form"/);
  assert.match(html, /id="rag-question"/);
  assert.match(html, /id="rag-ask-submit"/);
  assert.match(html, /id="rag-results"/);
  assert.equal(html.includes('id="rag-db-path"'), false);
  assert.match(html, /\/api\/rag\/ask/);
  assert.match(html, /relevancy /);
  assert.match(html, /source\.score/);
  // SQLite path belongs on SQL panels, not the RAG card
  const ragCardStart = html.indexOf('data-panel="rag"');
  const ragCardEnd = html.indexOf('data-panel="text-to-sql"');
  const ragCard = html.slice(ragCardStart, ragCardEnd);
  assert.doesNotMatch(ragCard, /data-sqlite-path=/);
  assert.doesNotMatch(ragCard, /Database:/);
  assert.match(html, /id="sql-db-path"/);
  assert.match(html, /id="raw-sql-db-path"/);
});

test("dashboard opens with RAG showcase quick links for unstructured and structured paths", () => {
  const html = renderDashboardHtml(workspace, catalog);
  const headerAt = html.indexOf('class="page-header"');
  const linksAt = html.indexOf('data-row="quick-links"');
  const etlAt = html.indexOf('data-section="etl"');
  assert.ok(headerAt > 0, "page header is present");
  assert.ok(linksAt > headerAt, "quick links sit under the page header");
  assert.ok(etlAt > linksAt, "workspaces follow the quick links");

  const linksSlice = html.slice(linksAt, etlAt);
  assert.match(linksSlice, /aria-label="RAG showcase quick links"/);
  assert.match(linksSlice, /RAG showcase/);
  assert.match(linksSlice, /Ask with retrieval across data formats/);
  assert.match(linksSlice, /free-form documents and for tables/);
  assert.match(linksSlice, /data-quick-link="unstructured"/);
  assert.match(linksSlice, /data-quick-link="structured"/);
  assert.match(linksSlice, /href="#rag-unstructured"/);
  assert.match(linksSlice, /href="#rag-structured"/);
  assert.match(linksSlice, /Documents and Notion-style corpus/);
  assert.match(linksSlice, /Databases and Airtable-style tables/);
  assert.match(linksSlice, /Ask documents/);
  assert.match(linksSlice, /Ask database/);
  assert.match(html, /class="live-dot"/);

  assert.match(html, /id="rag-unstructured"/);
  assert.match(html, /id="rag-structured"/);
  assert.ok(html.indexOf('id="rag-unstructured"') < html.indexOf('id="rag-structured"'));
});

/**
 * Track 3 regression lock: RAG / Ask documents is the retained showcase.
 * Other cleanup tracks may strip agents/inbox/payments — they must not remove
 * ETL ingest, vector-store connect, or the query-workspace document-ask UI.
 */
test("dashboard inline script parses", () => {
  const html = renderDashboardHtml(workspace, catalog);
  const start = html.indexOf("<script>");
  const end = html.lastIndexOf("</script>");
  assert.ok(start > 0 && end > start);
  const script = html.slice(start + "<script>".length, end);
  assert.doesNotThrow(() => {
    new Function(script);
  });
});

test("dashboard retains RAG showcase surfaces: ETL ingest, vector connect, and query Ask documents", () => {
  const html = renderDashboardHtml(workspace, catalog);

  const linksAt = html.indexOf('data-row="quick-links"');
  const etlAt = html.indexOf('data-section="etl"');
  const databaseAt = html.indexOf('data-section="database"');
  const queryAt = html.indexOf('data-section="query"');
  const footerAt = html.indexOf('<footer class="colophon">');
  assert.ok(linksAt > 0, "RAG showcase quick links must remain");
  assert.ok(etlAt > linksAt, "ETL loading workspace follows quick links");
  assert.ok(databaseAt > etlAt, "database configuration follows ETL");
  assert.ok(queryAt > databaseAt, "query workspace follows database configuration");
  assert.ok(footerAt > queryAt, "footer stays after query workspace");
  assert.doesNotMatch(html, /data-section="automations"/);

  const etlSlice = html.slice(etlAt, databaseAt);
  assert.match(etlSlice, /ETL loading workspace/);
  assert.match(etlSlice, /data-panel="etl-ingest"/);
  assert.match(etlSlice, /id="etl-dropzone"/);
  assert.match(etlSlice, /id="etl-ingest-form"/);
  assert.match(etlSlice, /\/api\/rag\/ingest/);
  assert.match(etlSlice, /data-panel="vector-connect"/);
  assert.match(etlSlice, /Connect vector store/);
  assert.match(etlSlice, /id="vector-connect-form"/);
  assert.match(etlSlice, /\/api\/rag\/vector-store/);
  assert.match(etlSlice, /<option value="local"/);
  assert.match(etlSlice, /<option value="elasticsearch"/);
  assert.match(etlSlice, /<option value="pinecone"/);
  assert.match(etlSlice, /<option value="weaviate"/);

  const querySlice = html.slice(queryAt, footerAt);
  assert.match(querySlice, /Ask documents and tables/);
  assert.match(querySlice, /data-row="rag-title"/);
  assert.match(querySlice, /data-panel="rag"/);
  assert.match(querySlice, /data-showcase="rag"/);
  assert.match(querySlice, /data-showcase-tag="rag">showcase</);
  assert.match(querySlice, /aria-label="Ask documents"/);
  assert.match(querySlice, /<h3>Ask documents<\/h3>/);
  assert.match(querySlice, /id="rag-ask-form"/);
  assert.match(querySlice, /id="rag-question"/);
  assert.match(querySlice, /id="rag-ask-submit"/);
  assert.match(querySlice, /id="rag-results"/);
  assert.match(querySlice, /\/api\/rag\/ask/);
  assert.match(querySlice, /data-panel="rag-store-selector"/);
  assert.match(querySlice, /id="rag-store-select"/);
  assert.match(querySlice, /Query vector store/);
  assert.match(querySlice, /data-panel="text-to-sql"/);
  assert.match(querySlice, /data-panel="raw-sql"/);
  assert.doesNotMatch(querySlice, /id="lookup-records-form"/);
  assert.match(html, /data-section="query"[\s\S]*data-panel="rag"[\s\S]*id="rag-ask-form"/);
});

test("dashboard RAG panel shows store selector without a separate active store status", () => {
  const html = renderDashboardHtml(workspace, catalog);
  const ragStart = html.indexOf('data-panel="rag"');
  const ragEnd = html.indexOf('data-panel="text-to-sql"');
  const ragCard = html.slice(ragStart, ragEnd);

  assert.match(ragCard, /data-vector-store-kind="local"/);
  assert.doesNotMatch(ragCard, /id="rag-store-status"/);
  assert.doesNotMatch(ragCard, /Active store/);
  assert.doesNotMatch(ragCard, /id="rag-store-endpoint"/);
  assert.doesNotMatch(ragCard, /id="rag-store-index"/);
  assert.doesNotMatch(ragCard, /id="rag-store-auth"/);
  assert.match(ragCard, /Local document store/);
  assert.match(ragCard, /\.tfai\/rag\/index\.json/);
  assert.doesNotMatch(ragCard, /data-panel="vector-connect"/);
  assert.doesNotMatch(ragCard, /id="vector-connect-form"/);
  assert.doesNotMatch(ragCard, /id="etl-dropzone"/);
  assert.match(ragCard, /ETL loading workspace above/);
  assert.match(ragCard, /data-panel="rag-store-selector"/);
  assert.match(ragCard, /id="rag-store-select"/);
  assert.match(ragCard, /class="rag-controls-stack"[^>]*data-layout="vertical"/);
  assert.match(ragCard, /class="rag-row-stack"[^>]*data-layout="vertical"/);
  assert.doesNotMatch(ragCard, /class="rag-row rag-row-stack"/);
  assert.doesNotMatch(ragCard, /<div class="rag-row">/);

  const ragRowRuleAt = html.indexOf(".rag-row {");
  const stackRuleAt = html.indexOf(".rag-controls-stack,");
  const askStackRuleAt = html.indexOf('.rag-row-stack[data-layout="vertical"]');
  assert.ok(ragRowRuleAt > 0, "horizontal .rag-row rule remains for ETL");
  assert.ok(stackRuleAt > ragRowRuleAt, "vertical stack CSS must follow .rag-row so it wins");
  assert.ok(askStackRuleAt > ragRowRuleAt, "ask-row stack CSS must follow .rag-row so it wins");
  assert.match(html, /\.rag-controls-stack,\s*\.rag-controls-stack\[data-layout="vertical"\]\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(
    html,
    /\.rag-row-stack\[data-layout="vertical"\]\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s,
  );
  assert.match(html, /\.rag-row-stack #rag-ask-submit\s*\{[^}]*width:\s*100%/s);

  const sqlStart = html.indexOf('data-panel="text-to-sql"');
  const rawStart = html.indexOf('data-panel="raw-sql"');
  const sqlCard = html.slice(sqlStart, rawStart);
  assert.doesNotMatch(sqlCard, /vector-connect/);
  assert.doesNotMatch(sqlCard, /Connect vector store/);
});

test("dashboard query workspace store selector lists registered stores and stays out of ETL", () => {
  const html = renderDashboardHtml(workspace, catalog, {
    vectorStore: {
      kind: "elasticsearch",
      label: "Elasticsearch",
      endpoint: "http://127.0.0.1:9200",
      indexName: "docs",
      authMode: "apiKey",
      active: true,
    },
    registeredStores: [
      {
        kind: "local",
        label: "Local document store",
        endpoint: ".tfai/rag/index.json",
        indexName: "local",
        authMode: "local",
        active: false,
      },
      {
        kind: "elasticsearch",
        label: "Elasticsearch",
        endpoint: "http://127.0.0.1:9200",
        indexName: "docs",
        authMode: "apiKey",
        active: true,
      },
      {
        kind: "pinecone",
        label: "Pinecone",
        endpoint: "https://idx.svc.pinecone.io",
        indexName: "company",
        authMode: "apiKey",
        active: false,
      },
      {
        kind: "weaviate",
        label: "Weaviate",
        endpoint: "https://demo.weaviate.cloud",
        indexName: "Document",
        authMode: "apiKey",
        active: false,
      },
    ],
  });

  const etlAt = html.indexOf('data-section="etl"');
  const databaseAt = html.indexOf('data-section="database"');
  const queryAt = html.indexOf('data-section="query"');
  const footerAt = html.indexOf('<footer class="colophon">');
  assert.ok(databaseAt > etlAt, "database workspace remains below ETL");
  assert.ok(queryAt > databaseAt, "query workspace remains below database configuration");

  const etlSlice = html.slice(etlAt, databaseAt);
  const databaseSlice = html.slice(databaseAt, queryAt);
  assert.doesNotMatch(etlSlice, /id="rag-store-select"/);
  assert.doesNotMatch(etlSlice, /data-panel="rag-store-selector"/);
  assert.doesNotMatch(etlSlice, /id="database-config-form"/);
  assert.match(etlSlice, /id="vector-connect-form"/);

  assert.match(databaseSlice, /Database configuration workspace/);
  assert.match(databaseSlice, /id="database-config-form"/);
  assert.match(databaseSlice, /\/api\/database\/connector/);
  assert.doesNotMatch(databaseSlice, /id="rag-store-select"/);
  assert.doesNotMatch(databaseSlice, /id="etl-dropzone"/);

  const querySlice = html.slice(queryAt, footerAt);
  assert.match(querySlice, /data-panel="rag-store-selector"/);
  assert.match(querySlice, /id="rag-store-select"/);
  assert.match(querySlice, /Query vector store/);
  assert.match(querySlice, /<option value="local"/);
  assert.match(querySlice, /<option value="elasticsearch"[^>]*selected/);
  assert.match(querySlice, /<option value="pinecone"/);
  assert.match(querySlice, /<option value="weaviate"/);
  assert.match(querySlice, /idx\.svc\.pinecone\.io/);
  assert.match(querySlice, /demo\.weaviate\.cloud/);
  assert.doesNotMatch(querySlice, /id="vector-connect-form"/);
  assert.doesNotMatch(querySlice, /id="database-config-form"/);
  assert.doesNotMatch(querySlice, /id="etl-dropzone"/);
  assert.match(querySlice, /database configuration workspace above/);
});

test("dashboard ETL loading workspace sits above the query workspace with ingest and connect controls", () => {
  const html = renderDashboardHtml(workspace, catalog);
  const etlAt = html.indexOf('data-section="etl"');
  const databaseAt = html.indexOf('data-section="database"');
  const queryAt = html.indexOf('data-section="query"');
  const etlBreakAt = html.indexOf('data-section-break="etl-database"');
  const databaseBreakAt = html.indexOf('data-section-break="database-query"');
  const footerAt = html.indexOf('<footer class="colophon">');

  assert.ok(etlAt > 0, "ETL section is present");
  assert.doesNotMatch(html, /data-section="monitoring"/);
  assert.ok(etlBreakAt > etlAt, "break follows ETL");
  assert.ok(databaseAt > etlBreakAt, "database workspace follows ETL");
  assert.ok(databaseBreakAt > databaseAt, "query break follows database");
  assert.ok(queryAt > databaseBreakAt, "query workspace follows database");
  assert.ok(footerAt > queryAt, "footer stays last");

  const etlSlice = html.slice(etlAt, databaseAt);
  const databaseSlice = html.slice(databaseAt, queryAt);
  assert.match(etlSlice, /ETL loading workspace/);
  assert.match(etlSlice, /Ingest documents into your vector store/);
  assert.match(etlSlice, /data-row="etl-title"/);
  assert.match(etlSlice, /data-row="etl-workspace"/);
  assert.match(etlSlice, /data-panel="etl-ingest"/);
  assert.match(etlSlice, /id="etl-dropzone"/);
  assert.match(etlSlice, /id="etl-file-input"/);
  assert.match(etlSlice, /id="etl-url"/);
  assert.match(etlSlice, /id="etl-ingest-form"/);
  assert.match(etlSlice, /id="etl-preview-submit"/);
  assert.match(etlSlice, /Preview chunks/);
  assert.match(etlSlice, /data-panel="etl-chunk-preview"/);
  assert.match(etlSlice, /id="etl-chunk-preview"/);
  assert.match(etlSlice, /id="etl-ingest-progress"/);
  assert.match(html, /\/api\/rag\/ingest\/preview/);
  assert.match(html, /Extracted document structure/);
  assert.match(html, /Chunks ready to embed/);
  assert.match(etlSlice, /id="etl-ingest-results"/);
  assert.match(etlSlice, /id="etl-ingest-summary"/);
  assert.match(etlSlice, /id="etl-ingest-document-list"/);
  assert.match(etlSlice, /data-panel="etl-ingest-documents"/);
  assert.match(etlSlice, /aria-label="Ingested documents"/);
  assert.match(html, /function showEtlResult\(message, ok, sources\)/);
  assert.match(html, /data-ingest-document/);
  assert.match(html, /etl-doc-name/);
  assert.match(html, /showEtlResult\(summary, true, sources\)/);
  assert.match(html, /Array\.isArray\(body\.sources\) \? body\.sources : \[\]/);
  assert.match(etlSlice, /\/api\/rag\/ingest/);
  assert.match(etlSlice, /data-panel="vector-connect"/);
  assert.match(etlSlice, /Connect vector store/);
  assert.match(etlSlice, /id="vector-connect-form"/);
  assert.match(etlSlice, /id="vector-kind"/);
  assert.match(etlSlice, /id="vector-local-path"/);
  assert.match(etlSlice, /id="vector-host"/);
  assert.match(etlSlice, /id="vector-port"/);
  assert.match(etlSlice, /id="vector-index"/);
  assert.match(etlSlice, /id="vector-auth-type"/);
  assert.match(etlSlice, /id="vector-api-key"/);
  assert.match(etlSlice, /id="vector-tls"/);
  assert.match(etlSlice, /class="vector-check"/);
  assert.match(etlSlice, /Use HTTPS/);
  assert.match(html, /\.vector-connect-form input:not\(\[type="checkbox"\]\)/);
  assert.match(html, /\.vector-check input,\s*#vector-tls\s*\{[^}]*width:\s*auto/);
  assert.match(html, /\.vector-check\s*\{[^}]*align-items:\s*center/);
  assert.match(etlSlice, /id="vector-fields-pinecone"/);
  assert.match(etlSlice, /id="vector-pinecone-api-key"/);
  assert.match(etlSlice, /id="vector-pinecone-host"/);
  assert.match(etlSlice, /id="vector-pinecone-index"/);
  assert.match(etlSlice, /id="vector-fields-weaviate"/);
  assert.match(etlSlice, /id="vector-weaviate-url"/);
  assert.match(etlSlice, /id="vector-weaviate-api-key"/);
  assert.match(etlSlice, /id="vector-weaviate-collection"/);
  assert.match(etlSlice, /<option value="pinecone"/);
  assert.match(etlSlice, /<option value="weaviate"/);
  assert.doesNotMatch(etlSlice, /coming soon/i);
  assert.match(etlSlice, /\/api\/rag\/vector-store/);
  assert.doesNotMatch(etlSlice, /data-panel="text-to-sql"/);
  assert.doesNotMatch(etlSlice, /id="raw-sql-form"/);
  assert.doesNotMatch(etlSlice, /id="database-config-form"/);

  assert.match(databaseSlice, /data-panel="database-connect"/);
  assert.match(databaseSlice, /data-panel="database-status"/);
  assert.match(databaseSlice, /id="database-provider-id"/);

  const querySlice = html.slice(queryAt, footerAt);
  assert.match(querySlice, /data-panel="rag"/);
  assert.doesNotMatch(querySlice, /data-panel="etl-ingest"/);
  assert.doesNotMatch(querySlice, /id="vector-connect-form"/);
  assert.doesNotMatch(querySlice, /id="database-config-form"/);
});

test("dashboard RAG panel reflects an active Elasticsearch vector store", () => {
  const html = renderDashboardHtml(workspace, catalog, {
    vectorStore: {
      kind: "elasticsearch",
      label: "Elasticsearch",
      endpoint: "https://es.example.com:9243",
      indexName: "company-docs",
      authMode: "apiKey",
      active: true,
    },
  });
  const ragCard = html.slice(html.indexOf('data-panel="rag"'), html.indexOf('data-panel="text-to-sql"'));
  assert.match(ragCard, /data-vector-store-kind="elasticsearch"/);
  assert.match(ragCard, /id="rag-store-pill">Elasticsearch</);
  assert.match(ragCard, /id="rag-store-select"/);
  assert.match(ragCard, /https:\/\/es\.example\.com:9243/);
  assert.match(ragCard, /company-docs/);
  assert.doesNotMatch(ragCard, /id="rag-store-status"/);
  assert.doesNotMatch(ragCard, /Active store/);
  assert.equal(ragCard.includes("super-secret"), false);
});

test("dashboard query panels are tagged unstructured or structured", () => {
  const html = renderDashboardHtml(workspace, catalog);
  const ragStart = html.indexOf('data-panel="rag"');
  const sqlStart = html.indexOf('data-panel="text-to-sql"');
  const rawStart = html.indexOf('data-panel="raw-sql"');
  const footerAt = html.indexOf('<footer class="colophon">');
  const ragCard = html.slice(ragStart, sqlStart);
  const sqlCard = html.slice(sqlStart, rawStart);
  const rawCard = html.slice(rawStart, footerAt);

  assert.match(ragCard, /data-kind="unstructured"/);
  assert.match(ragCard, /data-kind-tag="unstructured">unstructured</);
  assert.doesNotMatch(ragCard, /data-kind-tag="structured"/);

  assert.match(sqlCard, /data-kind="structured"/);
  assert.match(sqlCard, /data-kind-tag="structured">structured</);
  assert.doesNotMatch(sqlCard, /data-kind-tag="unstructured"/);

  assert.match(rawCard, /data-kind="structured"/);
  assert.match(rawCard, /data-kind-tag="structured">structured</);
  assert.doesNotMatch(rawCard, /data-kind-tag="unstructured"/);
});

test("dashboard stacks RAG, text-to-SQL, and raw SQL vertically in the query workspace", () => {
  const html = renderDashboardHtml(workspace, catalog);
  assert.equal(html.includes("query-followups"), false, "raw SQL must not sit in a separate followups section");
  const titleAt = html.indexOf('data-row="rag-title"');
  const benchAt = html.indexOf('data-row="query-inputs"');
  const ragAt = html.indexOf('data-panel="rag"');
  const sqlAt = html.indexOf('data-panel="text-to-sql"');
  const rawAt = html.indexOf('data-panel="raw-sql"');
  assert.ok(titleAt > 0, "expected query workspace section header");
  assert.ok(benchAt > titleAt, "query inputs should sit under the query workspace header");
  assert.ok(ragAt > benchAt, "RAG panel belongs in the stacked query bench");
  assert.ok(sqlAt > ragAt, "text-to-SQL should sit below RAG");
  assert.ok(rawAt > sqlAt, "raw SQL should sit below text-to-SQL");
  const benchSlice = html.slice(benchAt, html.indexOf('<footer class="colophon">', benchAt));
  assert.match(
    benchSlice,
    /data-panel="rag"[\s\S]*data-panel="text-to-sql"[\s\S]*data-panel="raw-sql"/,
  );
  assert.match(html, /class="query-bench"[^>]*data-layout="vertical"/);
  assert.match(html, /\.query-bench\s*\{[^}]*flex-direction:\s*column/s);
  assert.doesNotMatch(html, /\.query-bench\s*\{[^}]*grid-template-columns:\s*repeat\(3,/s);
  assert.match(html, /\.query-workspace\s+\.sql-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  assert.match(html, /class="query-workspace-shell"/);
});

test("dashboard has no monitoring section and keeps ETL through query workspaces", () => {
  const html = renderDashboardHtml(workspace, catalog);
  const etlAt = html.indexOf('data-section="etl"');
  const databaseAt = html.indexOf('data-section="database"');
  const queryBreakAt = html.indexOf('data-section-break="database-query"');
  const queryAt = html.indexOf('data-section="query"');
  const queryTitleAt = html.indexOf('data-row="rag-title"');
  const benchAt = html.indexOf('data-row="query-inputs"');
  const footerAt = html.indexOf('<footer class="colophon">');

  assert.doesNotMatch(html, /data-section="monitoring"/);
  assert.doesNotMatch(html, /data-row="monitoring-title"/);
  assert.doesNotMatch(html, /class="metrics"/);
  assert.doesNotMatch(html, /class="ledger"/);
  assert.doesNotMatch(html, /Account, readiness, and AI jobs/);
  assert.doesNotMatch(html, /data-section="payments"/);
  assert.doesNotMatch(html, /Payment analytics/);
  assert.doesNotMatch(html, /\/api\/payments\//);
  assert.ok(etlAt > 0, "ETL workspace is present");
  assert.ok(databaseAt > etlAt, "database workspace follows ETL");
  assert.ok(queryBreakAt > databaseAt, "query break follows database configuration");
  assert.ok(queryAt > queryBreakAt, "query workspace follows database configuration");
  assert.ok(queryTitleAt > queryAt, "query header belongs inside query workspace");
  assert.ok(benchAt > queryTitleAt, "query panels follow the query header");
  assert.ok(footerAt > benchAt, "footer stays after the query workspace");

  assert.match(html, /Ask documents and tables/);
  assert.match(html, /class="section-break"/);
  assert.match(html, /class="query-workspace-shell"/);

  const querySlice = html.slice(queryAt, footerAt);
  assert.match(querySlice, /data-panel="rag"/);
  assert.match(querySlice, /data-panel="text-to-sql"/);
  assert.match(querySlice, /data-panel="raw-sql"/);
});

test("dashboard RAG path falls back when SQLite is not configured", () => {
  const html = renderDashboardHtml(
    {
      ...workspace,
      connectors: [
        {
          providerId: "postgres",
          status: "ready",
          fields: { connectionString: parts("postgres", "://", "app", ":", secret, "@", "localhost:5432/app") },
          formatOk: true,
        },
      ],
    },
    catalog,
  );
  assert.match(html, /No tables listed yet/);
  assert.match(html, /database configuration workspace above/);
  assert.equal(html.includes(secret), false);
});

test("dashboard text-to-SQL panel shows schema, form, and SQL endpoints", () => {
  const html = renderDashboardHtml(workspace, catalog, {
    sqlSchema: {
      dbPath: sqlitePath,
      tables: [
        {
          name: "stores",
          columns: [
            { name: "id", type: "INTEGER", notnull: true, pk: true },
            { name: "name", type: "TEXT", notnull: true, pk: false },
            { name: "city", type: "TEXT", notnull: false, pk: false },
          ],
        },
        {
          name: "products",
          columns: [
            { name: "id", type: "INTEGER", notnull: true, pk: true },
            { name: "name", type: "TEXT", notnull: true, pk: false },
          ],
        },
      ],
    },
  });
  assert.match(html, /data-panel="text-to-sql"/);
  assert.match(html, /id="sql-ask-form"/);
  assert.match(html, /id="sql-question"/);
  assert.match(html, /id="sql-ask-submit"/);
  assert.match(html, /id="sql-results"/);
  assert.match(html, /id="sql-schema-list"/);
  assert.match(html, /id="sql-schema"/);
  assert.match(html, /Ask database/);
  assert.match(html, /data-table="stores"/);
  assert.match(html, /data-table="products"/);
  assert.match(html, /\/api\/sql\/ask/);
  assert.match(html, /\/api\/sql\/schema/);
  // RAG panel still present in the stacked query bench
  assert.match(html, /id="rag-ask-form"/);
  assert.match(html, /\/api\/rag\/ask/);
});

test("dashboard raw SQL panel shows input, endpoint, and error display hooks", () => {
  const html = renderDashboardHtml(workspace, catalog);
  assert.match(html, /data-panel="raw-sql"/);
  assert.match(html, /id="raw-sql-form"/);
  assert.match(html, /id="raw-sql-input"/);
  assert.match(html, /id="raw-sql-submit"/);
  assert.match(html, /id="raw-sql-results"/);
  assert.match(html, /data-error-display="raw-sql"/);
  assert.match(html, /\/api\/sql\/raw/);
  assert.match(html, /Run SELECT/);
  assert.match(html, /showSqlError/);
  assert.match(html, /Read-only SQL errors show below/);
  assert.match(html, /id="raw-sql-db-path"/);
  assert.match(html, new RegExp(sqlitePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  // Shares the stacked query bench with NL text-to-SQL and RAG
  assert.match(html, /data-panel="text-to-sql"/);
  assert.match(html, /\/api\/sql\/ask/);
  assert.match(html, /\/api\/rag\/ask/);
  assert.equal(html.includes("query-followups"), false);
});

test("dashboard has no payment analytics UI or payment API endpoints", () => {
  const html = renderDashboardHtml(
    {
      ...workspace,
      connectors: [
        ...workspace.connectors,
        { providerId: "stripe", status: "ready", fields: { secretKey: secret }, formatOk: true },
      ],
    },
    catalog,
  );
  const etlAt = html.indexOf('data-section="etl"');
  const queryAt = html.indexOf('data-section="query"');
  assert.ok(etlAt > 0, "ETL is present");
  assert.ok(queryAt > etlAt, "query workspace stays below ETL");
  assert.doesNotMatch(html, /data-section="monitoring"/);
  assert.doesNotMatch(html, /data-section="payments"/);
  assert.doesNotMatch(html, /data-row="payments-title"/);
  assert.doesNotMatch(html, /data-row="payments-workspace"/);
  assert.doesNotMatch(html, /Payment analytics/);
  assert.doesNotMatch(html, /Volume from the processor on file/);
  assert.doesNotMatch(html, /id="payments-login-form"/);
  assert.doesNotMatch(html, /id="payments-pull"/);
  assert.doesNotMatch(html, /\/api\/payments\//);
  assert.doesNotMatch(html, /payments-shell/);
  assert.equal(html.includes(secret), false);
});

test("dashboard has no automations tab, inbox, or agents UI and keeps secrets out of the page", () => {
  const html = renderDashboardHtml(
    {
      ...workspace,
      connectors: [
        ...workspace.connectors,
        { providerId: "stripe", status: "ready", fields: { secretKey: secret }, formatOk: true },
        { providerId: "gmail", status: "ready", fields: { email: "shop@example.com" }, formatOk: true },
      ],
    },
    catalog,
  );
  const benchAt = html.indexOf('data-row="query-inputs"');
  const footerAt = html.indexOf('<footer class="colophon">');
  assert.ok(benchAt > 0, "query workspace is present");
  assert.ok(footerAt > benchAt, "footer stays after the query workspace");
  assert.doesNotMatch(html, /data-dash-tab=/);
  assert.doesNotMatch(html, /data-tab-panel=/);
  assert.doesNotMatch(html, /data-section="automations"/);
  assert.doesNotMatch(html, /id="lookup-records-form"/);
  assert.doesNotMatch(html, /id="lookup-tables-form"/);
  assert.doesNotMatch(html, /id="automations-canvas"/);
  assert.doesNotMatch(html, /Missed-call booking/);
  assert.doesNotMatch(html, /Inbox help|Front desk agents|id="gmail"|data-gmail-view=|gmailClientScript|gmail-connect/);
  assert.doesNotMatch(html, /data-section="payments"/);
  assert.doesNotMatch(html, /data-section="monitoring"/);
  assert.match(html, /data-showcase="rag"/);
  assert.match(html, /data-panel="rag"/);
  assert.equal(html.includes(secret), false);
});
