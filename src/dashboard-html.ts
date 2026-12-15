import { businessLabel } from "./recommendations.js";
import type { Catalog, Workspace } from "./types.js";
import {
  activeStructuredConnector,
  DATABASE_FORM_PROVIDERS,
  describeConfiguredDatabase,
} from "./db-config.js";
import { sqliteDatabasePath } from "./store.js";
import { inspectSchema, type SchemaSnapshot } from "./text-to-sql.js";
import { localVectorStoreInfo, type VectorStorePublicInfo } from "./vector-store.js";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function elasticsearchHostPort(endpoint: string): { host: string; port: string } {
  try {
    const url = new URL(endpoint.includes("://") ? endpoint : `http://${endpoint}`);
    return {
      host: url.hostname,
      port: url.port || (url.protocol === "https:" ? "443" : "9200"),
    };
  } catch {
    return { host: "", port: "" };
  }
}

export type DashboardHtmlOptions = {
  /** Optional precomputed schema; when omitted, load from the workspace SQLite path if present. */
  sqlSchema?: SchemaSnapshot | null;
  /** Active unstructured vector store (local by default). */
  vectorStore?: VectorStorePublicInfo | null;
  /** Registered stores for the query-workspace RAG selector (local + configured remotes). */
  registeredStores?: VectorStorePublicInfo[] | null;
};

function loadSchemaForDashboard(sqlitePath: string | null, provided?: SchemaSnapshot | null): SchemaSnapshot | null {
  if (provided !== undefined) return provided;
  if (!sqlitePath) return null;
  try {
    return inspectSchema(sqlitePath);
  } catch {
    return null;
  }
}

function renderSqlSchemaOverview(
  schema: SchemaSnapshot | null,
  targetLabel: string,
  providerLabel: string,
): string {
  if (!schema || schema.tables.length === 0) {
    return `<p class="sql-empty" id="sql-schema-empty">No tables listed yet. Save a connection in the database configuration workspace above, or run <code>npm run seed:shoes</code> for sample SQLite data.</p>
<ul id="sql-schema-list" class="sql-schema-list" hidden></ul>`;
  }
  const items = schema.tables
    .map((table) => {
      const cols = table.columns.map((c) => `${escapeHtml(c.name)}:${escapeHtml(c.type || "?")}`).join(", ");
      return `<li data-table="${escapeHtml(table.name)}"><b>${escapeHtml(table.name)}</b><span class="sql-cols">${cols}</span></li>`;
    })
    .join("");
  const sourceMeta = providerLabel ? ` <span class="muted" id="sql-db-provider">(${escapeHtml(providerLabel)})</span>` : "";
  return `<p class="sql-db">Structured source: <code id="sql-db-path" data-structured-target="${escapeHtml(schema.dbPath)}">${escapeHtml(targetLabel)}</code>${sourceMeta}</p>
<ul id="sql-schema-list" class="sql-schema-list">${items}</ul>
<p class="sql-empty" id="sql-schema-empty" hidden></p>`;
}

function renderDatabaseFieldGroups(connector: ReturnType<typeof activeStructuredConnector>, selectedId: string): string {
  return DATABASE_FORM_PROVIDERS.map((provider) => {
    const hidden = provider.id !== selectedId ? " hidden" : "";
    const fields = provider.fields
      .map((field) => {
        const inputId = `database-field-${provider.id}-${field.id}`;
        const value =
          !field.secret && connector?.providerId === provider.id && connector.fields[field.id]
            ? escapeHtml(connector.fields[field.id]!)
            : "";
        const inputType = field.secret ? "password" : "text";
        return `<label class="rag-label" for="${inputId}">${escapeHtml(field.label)}</label>
      <input id="${inputId}" name="${escapeHtml(field.id)}" type="${inputType}" autocomplete="off" placeholder="${escapeHtml(field.placeholder)}" data-db-field="${escapeHtml(field.id)}" value="${value}" />`;
      })
      .join("");
    return `<div id="database-fields-${escapeHtml(provider.id)}" class="database-fields" data-db-provider-fields="${escapeHtml(provider.id)}"${hidden}>${fields}</div>`;
  }).join("");
}

export function renderDashboardHtml(
  workspace: Workspace,
  _catalog: Catalog,
  options: DashboardHtmlOptions = {},
): string {
  const generatedAt = new Date().toISOString();
  const when = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(generatedAt));
  const accountId = `local-${workspace.businessType}`;
  const region = "this-machine";
  const sqlitePath = sqliteDatabasePath(workspace);
  const structuredConnector = activeStructuredConnector(workspace);
  const structuredDb = describeConfiguredDatabase(structuredConnector);
  const selectedDatabaseProvider = structuredConnector?.providerId ?? "sqlite";
  const structuredTargetLabel = structuredDb.target;
  const structuredProviderLabel = structuredDb.providerId ? structuredDb.label : "";
  const sqlSchema = loadSchemaForDashboard(sqlitePath, options.sqlSchema);
  const vectorStore = options.vectorStore ?? localVectorStoreInfo(true);
  const registeredStores =
    options.registeredStores && options.registeredStores.length > 0
      ? options.registeredStores
      : [localVectorStoreInfo(vectorStore.kind === "local")].concat(
          vectorStore.kind !== "local" ? [{ ...vectorStore, active: true }] : [],
        );
  const vectorStorePill =
    vectorStore.kind === "local" ? "Local index" : vectorStore.label;
  const selectedQueryStore =
    registeredStores.find((store) => store.kind === vectorStore.kind)?.kind ??
    registeredStores.find((store) => store.active)?.kind ??
    "local";
  const ragStoreSelectorOptions = registeredStores
    .map((store) => {
      const selected = store.kind === selectedQueryStore ? " selected" : "";
      const detail =
        store.kind === "local"
          ? store.endpoint
          : `${store.endpoint} · ${store.indexName}`;
      return `<option value="${escapeHtml(store.kind)}" data-endpoint="${escapeHtml(store.endpoint)}" data-index="${escapeHtml(store.indexName)}" data-label="${escapeHtml(store.label)}"${selected}>${escapeHtml(store.label)} — ${escapeHtml(detail)}</option>`;
    })
    .join("");

  const querySectionHead = `<header class="section-head query-section-head" data-row="rag-title">
  <div>
    <p class="eyebrow">Query workspace</p>
    <h2>Ask documents and tables</h2>
    <p class="section-deck">Ask the unstructured index, or ask the structured database configured in the workspace above.</p>
  </div>
  <p class="gloss"><span class="live-meta"><span class="live-dot" aria-hidden="true"></span>This machine</span></p>
</header>`;

  const esEndpoint =
    vectorStore.kind === "elasticsearch" ? elasticsearchHostPort(vectorStore.endpoint) : { host: "", port: "" };

  const vectorConnectCard = `<section class="vector-connect" id="vector-connect" data-panel="vector-connect" aria-label="Connect vector store">
  <h4 class="vector-connect-title">Connect vector store</h4>
  <p class="vector-connect-hint">Choose a store type, edit its fields, and save. Credentials go to <code>.tfai/vector-store.json</code> (mode 600) or <code>TFAI_ES_*</code> env vars. Drop a JSON connect file as an alternative.</p>
  <div id="vector-dropzone" class="vector-dropzone" tabindex="0" role="button" aria-label="Drop vector store JSON credentials">
    <p>Drop a JSON credentials file here</p>
    <p class="muted">or choose a file</p>
    <input id="vector-file-input" type="file" accept="application/json,.json" />
  </div>
  <form id="vector-connect-form" class="vector-connect-form" action="/api/rag/vector-store" method="post">
    <label class="rag-label" for="vector-kind">Store type</label>
    <select id="vector-kind" name="kind" data-control="vector-kind">
      <option value="local"${vectorStore.kind === "local" ? " selected" : ""}>Local document store</option>
      <option value="elasticsearch"${vectorStore.kind === "elasticsearch" ? " selected" : ""}>Elasticsearch</option>
      <option value="pinecone"${vectorStore.kind === "pinecone" ? " selected" : ""}>Pinecone</option>
      <option value="weaviate"${vectorStore.kind === "weaviate" ? " selected" : ""}>Weaviate</option>
    </select>
    <div id="vector-fields-local" class="vector-fields" data-store-fields="local"${vectorStore.kind === "local" ? "" : " hidden"}>
      <label class="rag-label" for="vector-local-path">Index path</label>
      <input id="vector-local-path" name="path" type="text" autocomplete="off" value="${escapeHtml(vectorStore.kind === "local" ? vectorStore.endpoint : ".tfai/rag/index.json")}" placeholder=".tfai/rag/index.json" />
      <p class="vector-field-note">Uses the local RAG index on this machine. Saving this type switches RAG back to the local store.</p>
    </div>
    <div id="vector-fields-elasticsearch" class="vector-fields" data-store-fields="elasticsearch"${vectorStore.kind === "elasticsearch" ? "" : " hidden"}>
      <label class="rag-label" for="vector-host">Host</label>
      <input id="vector-host" name="host" type="text" autocomplete="off" placeholder="127.0.0.1" value="${escapeHtml(esEndpoint.host)}" />
      <div class="vector-grid">
        <div>
          <label class="rag-label" for="vector-port">Port</label>
          <input id="vector-port" name="port" type="number" min="1" max="65535" placeholder="9200" value="${escapeHtml(esEndpoint.port)}" />
        </div>
        <div>
          <label class="rag-label" for="vector-index">Index name</label>
          <input id="vector-index" name="index" type="text" autocomplete="off" placeholder="documents" value="${vectorStore.kind === "elasticsearch" ? escapeHtml(vectorStore.indexName) : ""}" />
        </div>
      </div>
      <label class="rag-label" for="vector-auth-type">Auth</label>
      <select id="vector-auth-type" name="authType" data-control="vector-auth">
        <option value="none"${vectorStore.kind === "elasticsearch" && vectorStore.authMode === "none" ? " selected" : ""}>None</option>
        <option value="apiKey"${vectorStore.kind === "elasticsearch" && vectorStore.authMode === "apiKey" ? " selected" : ""}>API key</option>
        <option value="basic"${vectorStore.kind === "elasticsearch" && vectorStore.authMode === "basic" ? " selected" : ""}>Username &amp; password</option>
      </select>
      <div id="vector-api-key-row" class="vector-auth-row"${vectorStore.kind === "elasticsearch" && vectorStore.authMode === "apiKey" ? "" : " hidden"}>
        <label class="rag-label" for="vector-api-key">API key</label>
        <input id="vector-api-key" name="apiKey" type="password" autocomplete="off" placeholder="Elasticsearch API key" />
      </div>
      <div id="vector-basic-row" class="vector-auth-row"${vectorStore.kind === "elasticsearch" && vectorStore.authMode === "basic" ? "" : " hidden"}>
        <label class="rag-label" for="vector-username">Username</label>
        <input id="vector-username" name="username" type="text" autocomplete="off" />
        <label class="rag-label" for="vector-password">Password</label>
        <input id="vector-password" name="password" type="password" autocomplete="off" />
      </div>
      <label class="vector-check"><input id="vector-tls" name="tls" type="checkbox" value="true"${vectorStore.kind === "elasticsearch" && vectorStore.endpoint.startsWith("https://") ? " checked" : ""} /> Use HTTPS</label>
    </div>
    <div id="vector-fields-pinecone" class="vector-fields" data-store-fields="pinecone"${vectorStore.kind === "pinecone" ? "" : " hidden"}>
      <label class="rag-label" for="vector-pinecone-api-key">API key</label>
      <input id="vector-pinecone-api-key" name="pineconeApiKey" type="password" autocomplete="off" placeholder="Pinecone API key" />
      <label class="rag-label" for="vector-pinecone-host">Index host</label>
      <input id="vector-pinecone-host" name="pineconeHost" type="text" autocomplete="off" placeholder="my-index-xxxx.svc.aped-xxxx.pinecone.io" value="${vectorStore.kind === "pinecone" ? escapeHtml(vectorStore.endpoint.replace(/^https?:\/\//, "")) : ""}" />
      <label class="rag-label" for="vector-pinecone-index">Index name</label>
      <input id="vector-pinecone-index" name="pineconeIndex" type="text" autocomplete="off" placeholder="documents" value="${vectorStore.kind === "pinecone" ? escapeHtml(vectorStore.indexName) : ""}" />
      <p class="vector-field-note">Needs a Pinecone API key plus the index host from the Pinecone console. Optional: override with <code>TFAI_PINECONE_*</code> env vars.</p>
    </div>
    <div id="vector-fields-weaviate" class="vector-fields" data-store-fields="weaviate"${vectorStore.kind === "weaviate" ? "" : " hidden"}>
      <label class="rag-label" for="vector-weaviate-url">REST URL</label>
      <input id="vector-weaviate-url" name="weaviateUrl" type="text" autocomplete="off" placeholder="https://your-cluster.weaviate.cloud" value="${vectorStore.kind === "weaviate" ? escapeHtml(vectorStore.endpoint) : ""}" />
      <label class="rag-label" for="vector-weaviate-api-key">API key <span class="muted">(optional for anonymous)</span></label>
      <input id="vector-weaviate-api-key" name="weaviateApiKey" type="password" autocomplete="off" placeholder="Weaviate API key" />
      <label class="rag-label" for="vector-weaviate-collection">Collection / class name</label>
      <input id="vector-weaviate-collection" name="weaviateCollection" type="text" autocomplete="off" placeholder="Document" value="${vectorStore.kind === "weaviate" ? escapeHtml(vectorStore.indexName) : ""}" />
      <p class="vector-field-note">Needs the Weaviate REST endpoint and collection name. API key is required for Weaviate Cloud; local anonymous clusters can leave it blank. Env: <code>TFAI_WEAVIATE_*</code>.</p>
    </div>
    <div class="vector-connect-actions">
      <button type="submit" id="vector-connect-submit">Save store</button>
      <button type="button" id="vector-disconnect" class="ghost">Reset to local</button>
    </div>
  </form>
  <p id="vector-connect-status" class="vector-connect-status" role="status" aria-live="polite" hidden></p>
</section>`;

  const etlIngestCard = `<section class="etl-ingest" id="etl-ingest" data-panel="etl-ingest" aria-label="Document ingestion">
  <h4 class="vector-connect-title">Load documents</h4>
  <p class="vector-connect-hint">PDF → Markdown → section chunks → embed → Elasticsearch. Drop PDF, Markdown, text, HTML, CSV, or JSON (or paste a URL). Preview shows the extracted structure beside the chunks that will be embedded.</p>
  <div id="etl-dropzone" class="etl-dropzone" tabindex="0" role="button" aria-label="Drop documents to ingest">
    <p>Drop documents here</p>
    <p class="muted">PDF, Markdown, text, HTML, CSV, JSON</p>
    <input id="etl-file-input" type="file" accept=".pdf,.md,.markdown,.txt,.html,.htm,.csv,.json,application/pdf,text/*" multiple />
  </div>
  <form id="etl-ingest-form" class="etl-ingest-form" action="/api/rag/ingest" method="post">
    <label class="rag-label" for="etl-url">Document or collection URL</label>
    <div class="rag-row">
      <input id="etl-url" name="url" type="url" autocomplete="off" placeholder="https://example.com/policy.pdf" />
    </div>
    <div class="etl-ingest-actions">
      <button type="button" id="etl-preview-submit" class="ghost">Preview chunks</button>
      <button type="submit" id="etl-ingest-submit">Ingest</button>
    </div>
  </form>
  <div id="etl-ingest-progress" class="etl-ingest-progress" role="status" aria-live="polite" hidden></div>
  <div id="etl-chunk-preview" class="etl-chunk-preview" data-panel="etl-chunk-preview" hidden>
    <div class="etl-chunk-preview-head">
      <h5 class="etl-chunk-preview-title">Chunk and embed preview</h5>
      <p id="etl-chunk-preview-meta" class="etl-chunk-preview-meta"></p>
    </div>
    <ol id="etl-pipeline-steps" class="etl-pipeline-steps" aria-label="Ingest pipeline stages"></ol>
    <div id="etl-chunk-preview-docs" class="etl-chunk-preview-docs"></div>
  </div>
  <div id="etl-ingest-results" class="etl-ingest-results" role="status" aria-live="polite" hidden>
    <p id="etl-ingest-summary" class="etl-ingest-summary"></p>
    <ul id="etl-ingest-document-list" class="etl-ingest-document-list" data-panel="etl-ingest-documents" aria-label="Ingested documents" hidden></ul>
  </div>
</section>`;

  const etlSectionHead = `<header class="section-head etl-section-head" data-row="etl-title">
  <div>
    <p class="eyebrow">ETL loading workspace</p>
    <h2>Ingest documents into your vector store</h2>
    <p class="section-deck">Connect an unstructured store, then load PDFs and other documents by drag-and-drop or URL. Query them from the RAG panel in the query workspace below.</p>
  </div>
  <p class="gloss"><span class="live-meta">Documents</span></p>
</header>`;

  const databaseProviderOptions = DATABASE_FORM_PROVIDERS.map(
    (provider) =>
      `<option value="${escapeHtml(provider.id)}"${provider.id === selectedDatabaseProvider ? " selected" : ""}>${escapeHtml(provider.label)}</option>`,
  ).join("");

  const databaseSectionHead = `<header class="section-head database-section-head" data-row="database-title">
  <div>
    <p class="eyebrow">Database configuration workspace</p>
    <h2>Connect structured records</h2>
    <p class="section-deck">Pick where this business keeps tables or spreadsheets. A successful save updates the plan and refreshes the schema shown in the query workspace below.</p>
  </div>
  <p class="gloss"><span class="live-meta"><span class="live-dot" aria-hidden="true"></span><span id="database-active-pill">${escapeHtml(structuredProviderLabel || "Not configured")}</span></span></p>
</header>`;

  const databaseConnectCard = `<section class="database-config" id="database-config" data-panel="database-connect" aria-label="Connect structured database">
  <h4 class="vector-connect-title">Connect database</h4>
  <p class="vector-connect-hint">Credentials are saved in <code>.tfai/workspace.json</code> (mode 600) on this machine. Secrets are not echoed back in this page.</p>
  <form id="database-config-form" class="database-config-form" action="/api/database/connector" method="post">
    <label class="rag-label" for="database-provider-id">Source type</label>
    <select id="database-provider-id" name="providerId" data-control="database-provider">
      ${databaseProviderOptions}
    </select>
    <div id="database-fields-root" class="database-fields-root">
      ${renderDatabaseFieldGroups(structuredConnector, selectedDatabaseProvider)}
    </div>
    <div class="vector-connect-actions">
      <button type="submit" id="database-config-submit">Save &amp; test connection</button>
    </div>
  </form>
  <p id="database-config-status" class="database-config-status" role="status" aria-live="polite" hidden></p>
</section>`;

  const databaseStatusCard = `<section class="database-status" data-panel="database-status" aria-label="Active database summary">
  <h4 class="vector-connect-title">On the plan</h4>
  <p class="vector-connect-hint">Saving switches what Ask database and Run SELECT search. SQLite, PostgreSQL, and MySQL run those queries. Other sources stay on the plan and refresh the schema list.</p>
  <dl class="database-status-dl">
    <div><dt>Type</dt><dd id="database-active-type">${escapeHtml(structuredProviderLabel || "—")}</dd></div>
    <div><dt>Target</dt><dd id="database-active-target"><code>${escapeHtml(structuredTargetLabel)}</code></dd></div>
  </dl>
</section>`;

  const ragAskCard = `<article class="sql-card rag-card query-cell" data-panel="rag" data-kind="unstructured" aria-label="Ask documents" data-showcase="rag" data-vector-store-kind="${escapeHtml(vectorStore.kind)}">
  <header class="entry-head compact">
    <div>
      <p class="service-id">RAG <span class="kind-tag" data-kind-tag="unstructured">unstructured</span> <span class="kind-tag" data-showcase-tag="rag">showcase</span></p>
      <h3>Ask documents</h3>
    </div>
    <p class="gloss"><span class="live-meta"><span class="live-dot" aria-hidden="true"></span><span id="rag-store-pill">${escapeHtml(vectorStorePill)}</span></span></p>
  </header>
  <section class="panel rag-panel" aria-label="Ask the unstructured index">
    <div class="rag-controls-stack" data-layout="vertical">
      <div class="rag-store-selector" data-panel="rag-store-selector">
        <label class="rag-label" for="rag-store-select">Query vector store</label>
        <select id="rag-store-select" name="storeKind" data-control="rag-store-select" aria-label="Vector store for RAG queries">
          ${ragStoreSelectorOptions}
        </select>
        <p class="rag-etl-hint">Choose which registered store this ask uses. Connect new stores in the ETL loading workspace above — this selector stays in the query workspace.</p>
      </div>
      <form id="rag-ask-form" class="rag-form" action="/api/rag/ask" method="post">
        <label class="rag-label" for="rag-question">Question</label>
        <div class="rag-row-stack" data-layout="vertical">
          <input id="rag-question" name="question" type="text" autocomplete="off" placeholder="Ask a question about your records…" required />
          <button type="submit" id="rag-ask-submit">Ask</button>
        </div>
      </form>
      <div id="rag-results" class="rag-results" role="status" aria-live="polite" hidden></div>
    </div>
  </section>
</article>`;

  const textToSqlCard = `<article class="sql-card query-cell" data-panel="text-to-sql" data-kind="structured" aria-label="Text to SQL">
  <header class="entry-head compact">
    <div>
      <p class="service-id">Text-to-SQL <span class="kind-tag" data-kind-tag="structured">structured</span></p>
      <h3>Ask database</h3>
    </div>
    <p class="gloss"><span class="live-meta">Read-only</span></p>
  </header>
  <section class="panel sql-panel" aria-label="Schema and SQL ask">
    <div id="sql-schema" class="sql-schema-compact">${renderSqlSchemaOverview(sqlSchema, structuredTargetLabel, structuredProviderLabel)}</div>
    <p class="rag-etl-hint sql-db-hint">Searches the source saved in the database configuration workspace above.</p>
    <form id="sql-ask-form" class="sql-form" action="/api/sql/ask" method="post">
      <label class="sql-label" for="sql-question">Question</label>
      <div class="sql-row">
        <input id="sql-question" name="question" type="text" autocomplete="off" placeholder="How many stores are there?" required />
        <button type="submit" id="sql-ask-submit">Run</button>
      </div>
    </form>
    <div id="sql-results" class="sql-results" role="status" aria-live="polite" hidden></div>
  </section>
</article>`;

  const rawSqlCard = `<article class="sql-card raw-sql query-cell" data-panel="raw-sql" data-kind="structured" aria-label="Raw SQL">
  <header class="entry-head compact">
    <div>
      <p class="service-id">Raw SQL <span class="kind-tag" data-kind-tag="structured">structured</span></p>
      <h3>Run SELECT</h3>
    </div>
    <p class="gloss"><span class="live-meta">Read-only</span></p>
  </header>
  <section class="panel sql-panel" aria-label="Raw SQL editor">
    <p class="sql-db">Structured source: <code id="raw-sql-db-path" data-structured-target="${escapeHtml(sqlSchema?.dbPath ?? structuredTargetLabel)}">${escapeHtml(structuredTargetLabel)}</code></p>
    <p class="rag-etl-hint sql-db-hint">Searches the source saved in the database configuration workspace above.</p>
    <form id="raw-sql-form" class="sql-form" action="/api/sql/raw" method="post">
      <label class="sql-label" for="raw-sql-input">SQL statement</label>
      <textarea id="raw-sql-input" name="sql" spellcheck="false" placeholder="SELECT id, name FROM stores LIMIT 10" required></textarea>
      <p class="raw-sql-error-hint">Read-only SQL errors show below.</p>
      <div class="raw-sql-actions">
        <button type="submit" id="raw-sql-submit">Execute</button>
      </div>
    </form>
    <div id="raw-sql-results" class="sql-results" role="status" aria-live="polite" hidden data-error-display="raw-sql"></div>
  </section>
</article>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(workspace.name)} · ToolFuse</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #141415;
      --bg-elevated: #19191b;
      --bg-panel: #19191b;
      --bg-header: #0f0f10;
      --bg-raised: #232325;
      --border: color-mix(in srgb, #ededed 10%, transparent);
      --border-soft: color-mix(in srgb, #ededed 7%, transparent);
      --text: #ededed;
      --text-secondary: #a1a1a6;
      --muted: #85858b;
      --orange: #ff9900;
      --orange-deep: #c77700;
      --ready: #4cc38a;
      --waiting: #ff9900;
      --idle: #85858b;
      --danger: #e5484d;
      --sans: "IBM Plex Sans", "Helvetica Neue", Helvetica, Arial, sans-serif;
      --mono: "IBM Plex Mono", ui-monospace, Consolas, monospace;
      --ease: cubic-bezier(0.22, 1, 0.36, 1);
      --radius-control: 8px;
      --radius-card: 12px;
      --radius-panel: 16px;
    }
    * { box-sizing: border-box; }
    html { color-scheme: dark; background: var(--bg); }
    body {
      margin: 0;
      min-height: 100vh;
      color: var(--text);
      font-family: var(--sans);
      font-size: 14px;
      font-weight: 400;
      line-height: 1.45;
      background: var(--bg);
    }
    ::selection {
      background: color-mix(in srgb, var(--orange) 28%, transparent);
      color: var(--text);
    }
    .console {
      max-width: 72rem;
      margin: 0 auto;
      padding: 0 24px 48px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px 24px;
      margin: 0 -24px 24px;
      padding: 12px 24px;
      min-height: 56px;
      background: var(--bg-header);
      border-bottom: 1px solid var(--border-soft);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 0;
      font-size: 16px;
      font-weight: 500;
      letter-spacing: 0;
    }
    .brand-mark {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      background: var(--orange);
    }
    .account-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
      margin: 0;
      color: var(--muted);
      font-size: 12px;
      font-family: var(--mono);
      line-height: 16px;
    }
    .account-meta span {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .account-meta code {
      font-family: var(--mono);
      font-size: 12px;
      color: var(--text-secondary);
      background: transparent;
      border: 0;
      border-radius: 0;
      padding: 0;
    }
    .page-header {
      display: grid;
      gap: 8px;
      margin-bottom: 24px;
    }
    .eyebrow {
      margin: 0;
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 400;
      letter-spacing: 0;
      text-transform: none;
    }
    h1 {
      margin: 0;
      font-size: clamp(28px, 3vw, 32px);
      font-weight: 500;
      letter-spacing: 0;
      line-height: 1.15;
    }
    .deck {
      margin: 0;
      max-width: 62ch;
      color: var(--text-secondary);
      font-size: 15px;
      line-height: 22px;
    }
    .quick-links {
      margin: 0 0 32px;
      padding: 20px 20px 20px;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-panel);
      background: var(--bg-panel);
      box-shadow: none;
    }
    .quick-links-head {
      display: grid;
      gap: 8px;
      margin: 0 0 16px;
    }
    .quick-links-head h2 {
      margin: 0;
      font-size: 18px;
      font-weight: 500;
      letter-spacing: 0;
      line-height: 1.3;
    }
    .quick-links-deck {
      margin: 0;
      max-width: 68ch;
      color: var(--text-secondary);
      font-size: 14px;
      line-height: 20px;
    }
    .quick-links-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .quick-link {
      display: grid;
      gap: 6px;
      padding: 16px;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-card);
      background: var(--bg-raised);
      color: inherit;
      text-decoration: none;
      min-width: 0;
      transition: border-color 140ms var(--ease), background 140ms var(--ease);
    }
    .quick-link:hover,
    .quick-link:focus-visible {
      border-color: color-mix(in srgb, var(--orange) 45%, var(--border));
      background: var(--bg-raised);
      outline: none;
    }
    .quick-link:focus-visible {
      outline: 2px solid color-mix(in srgb, var(--orange) 50%, transparent);
      outline-offset: 2px;
    }
    .quick-link-kicker {
      margin: 0;
      color: var(--muted);
      font-size: 12px;
      font-weight: 400;
      font-family: var(--mono);
      letter-spacing: 0;
      text-transform: none;
      line-height: 16px;
    }
    .quick-link-title {
      margin: 0;
      font-size: 15px;
      font-weight: 500;
      line-height: 1.3;
    }
    .quick-link-copy {
      margin: 0;
      color: var(--text-secondary);
      font-size: 13px;
      line-height: 18px;
    }
    .quick-link[data-kind="unstructured"],
    .quick-link[data-kind="structured"] {
      border-top: 1px solid var(--border-soft);
    }
    .quick-link[data-kind="unstructured"]:hover,
    .quick-link[data-kind="structured"]:hover {
      border-top-color: color-mix(in srgb, var(--orange) 45%, var(--border));
    }
    @media (max-width: 720px) {
      .quick-links-grid { grid-template-columns: 1fr; }
    }
    .dash-section {
      margin: 0;
    }
    .section-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin: 0 0 16px;
      padding: 0 0 12px;
      border-bottom: 1px solid var(--border-soft);
    }
    .section-head .eyebrow {
      margin-bottom: 4px;
    }
    .section-head h2 {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 500;
      letter-spacing: 0;
      line-height: 1.25;
    }
    .section-deck {
      margin: 0;
      max-width: 62ch;
      color: var(--text-secondary);
      font-size: 14px;
      line-height: 20px;
    }
    .section-break {
      display: block;
      height: 0;
      margin: 40px 0 32px;
      border: 0;
      border-top: 1px solid var(--border-soft);
      box-shadow: none;
    }
    .entry-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 1rem;
    }
    .service-id {
      margin: 0 0 0.2rem;
      color: var(--muted);
      font-family: var(--mono);
      font-size: 0.75rem;
    }
    h2 {
      margin: 0;
      font-size: 18px;
      font-weight: 500;
      line-height: 1.3;
    }
    .gloss { margin: 0; }
    .pill,
    .live-meta {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 0;
      border-radius: 0;
      font-size: 12px;
      font-weight: 400;
      font-family: var(--mono);
      letter-spacing: 0;
      text-transform: none;
      line-height: 16px;
      background: transparent;
      color: var(--muted);
      border: 0;
    }
    .live-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--orange);
      flex-shrink: 0;
    }
    .hint {
      margin: 8px 0 0;
      color: var(--text-secondary);
      font-size: 14px;
    }
    .panel h3 {
      margin: 0 0 8px;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border-soft);
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 500;
      letter-spacing: 0;
      text-transform: none;
    }
    .colophon {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem 1.5rem;
      margin-top: 1.35rem;
      padding-top: 0.85rem;
      border-top: 1px solid var(--border-soft);
      color: var(--muted);
      font-size: 0.82rem;
    }
    .colophon code {
      font-family: var(--mono);
      font-size: 0.8rem;
      color: var(--orange);
    }
    .query-workspace {
      margin-top: 0;
    }
    .query-section-head {
      margin-bottom: 16px;
      border-bottom-color: var(--border-soft);
    }
    .query-workspace-shell {
      background: var(--bg-panel);
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-panel);
      border-top: 1px solid var(--border-soft);
      overflow: hidden;
      box-shadow: none;
    }
    .query-bench {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 0;
      margin: 0;
      padding: 0;
      background: transparent;
      border: 0;
      border-radius: 0;
    }
    .query-bench > .sql-card,
    .query-cell {
      margin: 0;
      min-width: 0;
      width: 100%;
      box-shadow: none;
      border: 0;
      border-radius: 0;
      background: transparent;
      padding: 1rem 1.05rem 1.15rem;
    }
    .query-cell + .query-cell {
      border-left: 0;
      border-top: 1px solid var(--border-soft);
    }
    .query-cell .entry-head.compact h3 {
      margin: 0;
      font-size: 16px;
      font-weight: 500;
    }
    .kind-tag {
      display: inline;
      margin-left: 8px;
      padding: 0;
      border-radius: 0;
      border: 0;
      background: transparent;
      color: var(--muted);
      font-family: var(--mono);
      font-size: 12px;
      font-weight: 400;
      letter-spacing: 0;
      text-transform: none;
      vertical-align: baseline;
    }
    .kind-tag[data-kind-tag="unstructured"],
    .kind-tag[data-kind-tag="structured"],
    .kind-tag[data-showcase-tag="rag"] {
      border-color: transparent;
      background: transparent;
      color: var(--muted);
    }
    .rag-card { border-top-color: var(--border-soft); }
    .rag-panel { margin-top: 0; }
    .sql-schema-compact .sql-schema-list {
      max-height: 7.5rem;
      overflow: auto;
    }
    .sql-schema-compact .sql-db { margin-bottom: 0.45rem; }
    .rag-db {
      margin: 0 0 0.85rem;
      color: var(--muted);
      font-size: 0.84rem;
    }
    .rag-db code {
      font-family: var(--mono);
      font-size: 0.8rem;
      color: var(--text);
      background: var(--bg);
      border: 1px solid var(--border-soft);
      border-radius: 2px;
      padding: 0.12rem 0.4rem;
      word-break: break-all;
    }
    .database-section-head {
      border-bottom-color: var(--border-soft);
    }
    .database-status {
      margin: 0;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-card);
      background: var(--bg-raised);
      padding: 16px;
      min-width: 0;
    }
    .database-status-dl {
      margin: 12px 0 0;
      display: grid;
      gap: 8px;
    }
    .database-status-dl div {
      display: grid;
      grid-template-columns: 4.5rem minmax(0, 1fr);
      gap: 8px;
      align-items: baseline;
    }
    .database-status-dl dt {
      margin: 0;
      color: var(--muted);
      font-size: 12px;
      font-weight: 400;
      font-family: var(--mono);
    }
    .database-status-dl dd {
      margin: 0;
      color: var(--text);
      font-size: 0.82rem;
      word-break: break-all;
    }
    .database-status-dl code {
      font-family: var(--mono);
      font-size: 0.78rem;
    }
    .database-fields-root { display: grid; gap: 0.45rem; margin-top: 0.35rem; }
    .database-fields[hidden] { display: none; }
    .etl-workspace-shell,
    .database-workspace-shell {
      display: grid;
      grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
      gap: 16px;
      padding: 16px;
      background: var(--bg-panel);
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-panel);
      border-top: 1px solid var(--border-soft);
      box-shadow: none;
    }
    @media (max-width: 1100px) {
      .etl-workspace-shell,
      .database-workspace-shell { grid-template-columns: 1fr; }
    }
    .etl-ingest,
    .vector-connect,
    .database-config {
      margin: 0;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-card);
      background: var(--bg-raised);
      padding: 0.7rem 0.75rem 0.85rem;
      min-width: 0;
    }
    .vector-connect-title {
      margin: 0 0 8px;
      font-size: 15px;
      font-weight: 500;
    }
    .vector-connect-hint,
    .vector-field-note,
    .rag-etl-hint {
      margin: 0 0 0.65rem;
      color: var(--muted);
      font-size: 0.76rem;
      line-height: 1.4;
    }
    .vector-connect-hint code {
      font-family: var(--mono);
      font-size: 0.72rem;
      color: var(--orange);
    }
    .vector-fields { display: grid; gap: 0.45rem; margin-top: 0.35rem; }
    .vector-fields[hidden],
    .vector-auth-row[hidden] { display: none; }
    .vector-dropzone,
    .etl-dropzone {
      margin: 0 0 0.7rem;
      padding: 0.85rem 0.7rem;
      border: 1px dashed var(--border);
      border-radius: 2px;
      text-align: center;
      color: var(--muted);
      font-size: 0.8rem;
      background: var(--bg);
    }
    .vector-dropzone.dragover,
    .etl-dropzone.dragover {
      border-color: var(--orange);
      color: var(--text);
      background: rgba(255, 153, 0, 0.08);
    }
    .vector-dropzone p,
    .etl-dropzone p { margin: 0; }
    .vector-dropzone .muted,
    .etl-dropzone .muted { margin-top: 0.2rem; font-size: 0.72rem; }
    .vector-dropzone input[type="file"],
    .etl-dropzone input[type="file"] {
      display: block;
      margin: 0.55rem auto 0;
      max-width: 100%;
      font-size: 0.72rem;
      color: var(--muted);
    }
    .vector-connect-form,
    .database-config-form,
    .etl-ingest-form {
      display: grid;
      gap: 0.45rem;
      padding: 0;
    }
    .etl-ingest-progress,
    .etl-ingest-results {
      margin-top: 0.65rem;
      padding: 0.55rem 0.65rem;
      border-radius: 2px;
      border: 1px solid var(--border-soft);
      background: var(--bg);
      color: var(--muted);
      font-size: 0.78rem;
      white-space: pre-wrap;
    }
    .etl-ingest-progress.is-error,
    .etl-ingest-results.is-error {
      border-left: 3px solid var(--danger);
      color: var(--text);
    }
    .etl-ingest-results.is-ok {
      border-left: 3px solid #3fad27;
      color: var(--text);
    }
    .etl-ingest-summary {
      margin: 0;
    }
    .etl-ingest-document-list {
      list-style: none;
      margin: 0.55rem 0 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
    }
    .etl-ingest-document-list[hidden] {
      display: none;
    }
    .etl-ingest-document-list li {
      margin: 0;
      padding: 0.35rem 0.45rem;
      border: 1px solid var(--border-soft);
      border-radius: 2px;
      background: var(--bg-elevated);
      color: var(--text);
      font-family: var(--mono);
      font-size: 0.74rem;
      word-break: break-all;
    }
    .etl-ingest-document-list .etl-doc-label {
      display: block;
      margin-bottom: 4px;
      color: var(--muted);
      font-family: var(--mono);
      font-size: 12px;
      font-weight: 400;
      letter-spacing: 0;
      text-transform: none;
    }
    .etl-ingest-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 8px;
    }
    .etl-ingest-actions .ghost,
    #etl-preview-submit.ghost {
      margin: 0;
      padding: 8px 14px;
      min-height: 36px;
      border: 1px solid var(--border);
      border-radius: var(--radius-control);
      background: transparent;
      color: var(--text-secondary);
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .etl-ingest-actions #etl-ingest-submit {
      margin: 0;
      padding: 8px 14px;
      min-height: 36px;
      border: 1px solid color-mix(in srgb, #ededed 14%, transparent);
      border-radius: var(--radius-control);
      background: #ededed;
      color: #141415;
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .etl-chunk-preview {
      margin-top: 16px;
      padding: 16px;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-card);
      background: var(--bg);
    }
    .etl-chunk-preview[hidden] { display: none; }
    .etl-chunk-preview-head {
      display: grid;
      gap: 4px;
      margin: 0 0 12px;
    }
    .etl-chunk-preview-title {
      margin: 0;
      font-size: 14px;
      font-weight: 500;
    }
    .etl-chunk-preview-meta {
      margin: 0;
      color: var(--muted);
      font-family: var(--mono);
      font-size: 12px;
      line-height: 16px;
    }
    .etl-pipeline-steps {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      list-style: none;
      margin: 0 0 16px;
      padding: 0;
    }
    .etl-pipeline-steps li {
      margin: 0;
      padding: 4px 8px;
      border: 1px solid var(--border-soft);
      border-radius: 6px;
      background: var(--bg-raised);
      color: var(--text-secondary);
      font-family: var(--mono);
      font-size: 11px;
      line-height: 16px;
    }
    .etl-chunk-preview-docs {
      display: grid;
      gap: 16px;
    }
    .etl-preview-doc {
      display: grid;
      gap: 10px;
      padding-top: 12px;
      border-top: 1px solid var(--border-soft);
    }
    .etl-preview-doc:first-child {
      padding-top: 0;
      border-top: 0;
    }
    .etl-preview-doc-head {
      display: grid;
      gap: 4px;
    }
    .etl-preview-doc-name {
      margin: 0;
      font-size: 13px;
      font-weight: 500;
      font-family: var(--mono);
      word-break: break-all;
    }
    .etl-preview-doc-strategy {
      margin: 0;
      color: var(--text-secondary);
      font-size: 12px;
      line-height: 18px;
    }
    .etl-preview-split {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 12px;
    }
    @media (max-width: 900px) {
      .etl-preview-split { grid-template-columns: 1fr; }
    }
    .etl-preview-pane {
      min-width: 0;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-control);
      background: var(--bg-raised);
      overflow: hidden;
    }
    .etl-preview-pane-label {
      margin: 0;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border-soft);
      color: var(--muted);
      font-family: var(--mono);
      font-size: 11px;
      line-height: 16px;
    }
    .etl-preview-pane-body {
      margin: 0;
      padding: 10px;
      max-height: 280px;
      overflow: auto;
      white-space: pre-wrap;
      overflow-wrap: break-word;
      color: var(--text);
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.45;
    }
    .etl-preview-chunks {
      list-style: none;
      margin: 0;
      padding: 8px;
      display: grid;
      gap: 8px;
      max-height: 280px;
      overflow: auto;
    }
    .etl-preview-chunk {
      margin: 0;
      padding: 8px;
      border: 1px solid var(--border-soft);
      border-radius: 6px;
      background: var(--bg);
    }
    .etl-preview-chunk-meta {
      margin: 0 0 6px;
      color: var(--orange);
      font-family: var(--mono);
      font-size: 11px;
      line-height: 16px;
    }
    .etl-preview-chunk-text {
      margin: 0;
      white-space: pre-wrap;
      overflow-wrap: break-word;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.45;
    }
    .vector-grid {
      display: grid;
      grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
      gap: 0.5rem;
    }
    .vector-connect-form input:not([type="checkbox"]),
    .vector-connect-form select,
    .database-config-form input,
    .database-config-form select {
      width: 100%;
      margin: 0;
      padding: 0.45rem 0.6rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--text);
      font: inherit;
      font-size: 0.85rem;
    }
    .vector-check {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      margin: 0.15rem 0 0;
      color: var(--muted);
      font-size: 0.78rem;
    }
    .vector-check input,
    #vector-tls {
      width: auto;
      flex-shrink: 0;
      margin: 0;
      padding: 0;
      border: none;
      background: transparent;
      accent-color: var(--text);
    }
    .vector-connect-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
      margin-top: 0.25rem;
    }
    #vector-connect-submit,
    #database-config-submit {
      margin: 0;
      padding: 8px 14px;
      min-height: 36px;
      border: 1px solid var(--border);
      border-radius: var(--radius-control);
      background: var(--bg-elevated);
      color: var(--text);
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    #vector-disconnect.ghost {
      margin: 0;
      padding: 8px 14px;
      min-height: 36px;
      border: 1px solid transparent;
      border-radius: var(--radius-control);
      background: transparent;
      color: var(--muted);
      font: inherit;
      font-size: 13px;
      font-weight: 400;
      cursor: pointer;
    }
    .vector-connect-status,
    .database-config-status {
      margin: 0.65rem 0 0;
      padding: 0.45rem 0.55rem;
      border-radius: 2px;
      border: 1px solid var(--border-soft);
      background: var(--bg);
      color: var(--muted);
      font-size: 0.78rem;
    }
    .vector-connect-status.is-error,
    .database-config-status.is-error {
      border-left: 3px solid var(--danger);
      color: var(--text);
    }
    .database-config-status.is-ok {
      border-left: 3px solid #3fad27;
      color: var(--text);
    }
    .vector-connect-status.is-ok {
      border-left: 3px solid #3fad27;
      color: var(--text);
    }
    .rag-label {
      display: block;
      margin: 0 0 6px;
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 400;
      letter-spacing: 0;
      text-transform: none;
    }
    .rag-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0.5rem;
    }
    /* Query workspace RAG controls: force one control per row after .rag-row so the
       horizontal ETL/input+button grid cannot win. */
    .rag-controls-stack,
    .rag-controls-stack[data-layout="vertical"] {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 0.75rem;
      width: 100%;
    }
    .rag-store-selector,
    .rag-panel .rag-form,
    .rag-controls-stack > * {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      width: 100%;
      min-width: 0;
    }
    .rag-store-selector {
      margin: 0;
      padding: 0.55rem 0.7rem 0.65rem;
      border: 1px solid var(--border-soft);
      border-radius: 2px;
      background: rgba(0, 0, 0, 0.1);
      gap: 0.35rem;
    }
    .rag-store-selector .rag-label { margin-bottom: 0; }
    #rag-store-select {
      display: block;
      width: 100%;
      margin: 0;
      padding: 0.45rem 0.6rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--text);
      font: inherit;
      font-size: 0.85rem;
    }
    .rag-store-selector .rag-etl-hint { margin-bottom: 0; }
    .rag-panel .rag-form {
      gap: 0.35rem;
    }
    .rag-panel .rag-row-stack,
    .rag-controls-stack .rag-row-stack,
    .rag-row-stack[data-layout="vertical"] {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-auto-flow: row;
      align-items: stretch;
      gap: 0.5rem;
      width: 100%;
    }
    #rag-question {
      display: block;
      width: 100%;
      margin: 0;
      padding: 0.55rem 0.7rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--text);
      font: inherit;
      box-sizing: border-box;
    }
    #rag-question:focus {
      outline: 2px solid color-mix(in srgb, var(--orange) 55%, transparent);
      outline-offset: 1px;
      border-color: var(--orange);
    }
    #rag-ask-submit,
    .rag-panel #rag-ask-submit,
    .rag-row-stack #rag-ask-submit {
      display: block;
      width: 100%;
      margin: 0;
      padding: 10px 16px;
      min-height: 36px;
      border: 1px solid color-mix(in srgb, #ededed 14%, transparent);
      border-radius: var(--radius-control);
      background: #ededed;
      color: #141415;
      font: inherit;
      font-weight: 500;
      cursor: pointer;
      box-sizing: border-box;
      transition: background 140ms var(--ease), border-color 140ms var(--ease);
    }
    #rag-ask-submit:hover {
      background: #fff;
    }
    #rag-ask-submit:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .rag-results {
      margin-top: 16px;
      padding: 20px;
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-card);
      background: var(--bg-raised);
      white-space: pre-wrap;
      overflow-wrap: break-word;
      font-size: 15px;
      line-height: 1.5;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
    }
    .rag-results[hidden] { display: none; }
    .rag-results.is-error { border-left: 2px solid var(--danger); }
    .rag-results .sources {
      margin: 16px 0 0;
      padding-top: 12px;
      border-top: 1px solid var(--border-soft);
      color: var(--text-secondary);
      font-size: 13px;
      font-family: var(--mono);
      white-space: normal;
    }
    .rag-results .sources ul {
      margin: 8px 0 0;
      padding: 0;
      list-style: none;
    }
    .rag-results .sources li {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 16px;
      margin: 6px 0 0;
    }
    .rag-results .source-name {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .rag-results .source-score {
      flex: none;
      color: var(--text);
      font-variant-numeric: tabular-nums;
    }
    .sql-card {
      margin-top: 16px;
      background: var(--bg-panel);
      border: 1px solid var(--border-soft);
      border-radius: var(--radius-card);
      border-top: 1px solid var(--border-soft);
      padding: 16px 20px;
      box-shadow: none;
    }
    .query-workspace-shell .query-cell.sql-card {
      margin-top: 0;
      background: transparent;
      border: 0;
      border-radius: 0;
      border-top: 0;
      box-shadow: none;
      padding: 1rem 1.05rem 1.15rem;
    }
    .query-workspace-shell .query-cell.sql-card + .query-cell.sql-card {
      border-left: 0;
      border-top: 1px solid var(--border-soft);
    }
    .query-workspace .sql-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-auto-flow: row;
      align-items: stretch;
      gap: 0.5rem;
    }
    .query-workspace #sql-ask-submit {
      display: block;
      width: 100%;
      box-sizing: border-box;
    }
    .sql-card .entry-head { margin-bottom: 0.35rem; }
    .sql-card .hint { margin-top: 0.35rem; }
    .sql-panel { margin-top: 0.85rem; }
    .sql-db, .sql-empty {
      margin: 0 0 0.75rem;
      color: var(--muted);
      font-size: 0.84rem;
    }
    .sql-db code, .sql-empty code {
      font-family: var(--mono);
      font-size: 0.8rem;
      color: var(--text);
      background: var(--bg);
      border: 1px solid var(--border-soft);
      border-radius: 2px;
      padding: 0.12rem 0.4rem;
      word-break: break-all;
    }
    .sql-schema-list {
      list-style: none;
      margin: 0 0 0.85rem;
      padding: 0;
      display: grid;
      gap: 0.45rem;
    }
    .sql-schema-list li {
      padding: 0.45rem 0.55rem;
      background: var(--bg);
      border: 1px solid var(--border-soft);
      border-radius: 2px;
      font-size: 0.86rem;
    }
    .sql-schema-list b {
      display: block;
      font-family: var(--mono);
      font-size: 0.82rem;
      color: var(--orange);
      margin-bottom: 0.2rem;
    }
    .sql-cols {
      display: block;
      color: var(--muted);
      font-size: 0.8rem;
      font-family: var(--mono);
      overflow-wrap: anywhere;
    }
    .sql-label {
      display: block;
      margin: 0 0 6px;
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 400;
      letter-spacing: 0;
      text-transform: none;
    }
    .sql-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0.5rem;
    }
    #sql-question {
      width: 100%;
      margin: 0;
      padding: 0.55rem 0.7rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--text);
      font: inherit;
    }
    #sql-question:focus {
      outline: 2px solid color-mix(in srgb, var(--orange) 55%, transparent);
      outline-offset: 1px;
      border-color: var(--orange);
    }
    #sql-ask-submit {
      margin: 0;
      padding: 10px 16px;
      min-height: 36px;
      border: 1px solid color-mix(in srgb, #ededed 14%, transparent);
      border-radius: var(--radius-control);
      background: #ededed;
      color: #141415;
      font: inherit;
      font-weight: 500;
      cursor: pointer;
      transition: background 140ms var(--ease);
    }
    #sql-ask-submit:hover {
      background: #fff;
    }
    #sql-ask-submit:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .sql-results {
      margin-top: 0.85rem;
      padding: 0.7rem 0.75rem;
      border: 1px solid var(--border-soft);
      border-radius: 2px;
      background: var(--bg);
      font-size: 0.9rem;
      overflow-x: auto;
    }
    .sql-results[hidden] { display: none; }
    .sql-results.is-error { border-left: 3px solid var(--danger); white-space: pre-wrap; }
    .sql-used {
      margin: 0 0 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border-soft);
      font-family: var(--mono);
      font-size: 12px;
      color: var(--orange);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .sql-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    .sql-table th, .sql-table td {
      text-align: left;
      padding: 8px 8px;
      border-bottom: 1px solid var(--border-soft);
      vertical-align: top;
    }
    .sql-table th {
      color: var(--muted);
      font-size: 12px;
      font-weight: 400;
      text-transform: none;
      letter-spacing: 0;
      font-family: var(--mono);
    }
    .sql-answer {
      margin: 0.65rem 0 0;
      color: var(--muted);
      font-size: 0.84rem;
    }
    .sql-card.raw-sql { border-top-color: #879596; }
    #raw-sql-input {
      width: 100%;
      min-height: 5.5rem;
      margin: 0;
      padding: 0.55rem 0.7rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--text);
      font-family: var(--mono);
      font-size: 0.82rem;
      line-height: 1.45;
      resize: vertical;
    }
    #raw-sql-input:focus {
      outline: 2px solid color-mix(in srgb, var(--orange) 55%, transparent);
      outline-offset: 1px;
      border-color: var(--orange);
    }
    .raw-sql-actions {
      display: flex;
      justify-content: flex-end;
      margin-top: 0.5rem;
    }
    #raw-sql-submit {
      margin: 0;
      padding: 10px 16px;
      min-height: 36px;
      border: 1px solid var(--border);
      border-radius: var(--radius-control);
      background: var(--bg-elevated);
      color: var(--text);
      font: inherit;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 140ms var(--ease), color 140ms var(--ease);
    }
    #raw-sql-submit:hover {
      border-color: color-mix(in srgb, var(--orange) 50%, var(--border));
      color: var(--text);
    }
    #raw-sql-submit:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .raw-sql-error-hint {
      margin: 0.45rem 0 0;
      color: var(--muted);
      font-size: 0.78rem;
    }
    @media (max-width: 560px) {
      .console { padding: 0 0.9rem 2.5rem; }
      .topbar { margin: 0 -0.9rem 1.15rem; padding: 0.7rem 0.9rem; }
      .entry-head { flex-direction: column; align-items: flex-start; }
    }
  </style>
</head>
<body>
  <main class="console">
    <div class="topbar">
      <p class="brand"><span class="brand-mark" aria-hidden="true"></span>ToolFuse</p>
      <p class="account-meta">
        <span>Account <code>${escapeHtml(accountId)}</code></span>
        <span>Region <code>${escapeHtml(region)}</code></span>
        <span>Local console</span>
      </p>
    </div>
    <header class="page-header">
      <p class="eyebrow">Data dashboard</p>
      <h1>${escapeHtml(workspace.name)}</h1>
      <p class="deck">${escapeHtml(businessLabel(workspace.businessType))}. Connect sources, then ask over documents and tables with retrieval-augmented generation on this machine.</p>
    </header>
    <nav class="quick-links" data-row="quick-links" aria-label="RAG showcase quick links">
      <div class="quick-links-head">
        <p class="eyebrow">RAG showcase</p>
        <h2>Ask with retrieval across data formats</h2>
        <p class="quick-links-deck">Same console for free-form documents and for tables. Unstructured paths use a vector index; structured paths use schema and SQL.</p>
      </div>
      <div class="quick-links-grid">
        <a class="quick-link" data-kind="unstructured" href="#rag-unstructured" data-quick-link="unstructured">
          <p class="quick-link-kicker">Unstructured</p>
          <p class="quick-link-title">Documents and Notion-style corpus</p>
          <p class="quick-link-copy">Ingest into a vector store, then Ask documents with citations.</p>
        </a>
        <a class="quick-link" data-kind="structured" href="#rag-structured" data-quick-link="structured">
          <p class="quick-link-kicker">Structured</p>
          <p class="quick-link-title">Databases and Airtable-style tables</p>
          <p class="quick-link-copy">Connect a source, then Ask database or run SELECT.</p>
        </a>
      </div>
    </nav>
    <section id="rag-unstructured" class="dash-section etl-section" data-section="etl" aria-label="ETL loading workspace">
      ${etlSectionHead}
      <div class="etl-workspace-shell" data-row="etl-workspace">
        ${etlIngestCard}
        ${vectorConnectCard}
      </div>
    </section>
    <hr class="section-break" data-section-break="etl-database" aria-hidden="true" />
    <section id="rag-structured" class="dash-section database-section" data-section="database" aria-label="Database configuration workspace">
      ${databaseSectionHead}
      <div class="database-workspace-shell" data-row="database-workspace">
        ${databaseConnectCard}
        ${databaseStatusCard}
      </div>
    </section>
    <hr class="section-break" data-section-break="database-query" aria-hidden="true" />
    <section class="dash-section query-workspace" data-section="query" aria-label="Query workspace">
      ${querySectionHead}
      <div class="query-workspace-shell">
        <div class="query-bench" data-row="query-inputs" data-layout="vertical">
          ${ragAskCard}
          ${textToSqlCard}
          ${rawSqlCard}
        </div>
      </div>
    </section>
    <footer class="colophon">
      <span>Generated ${escapeHtml(when)}</span>
      <span>Next, run <code>tfai test</code> to confirm the keys on file.</span>
    </footer>
  </main>
  <script>
    (function () {
      function paintSqlTable(container, columns, rows) {
        if (rows.length === 0) {
          var emptyMsg = document.createElement("div");
          emptyMsg.textContent = "No rows matched.";
          container.appendChild(emptyMsg);
          return;
        }
        var table = document.createElement("table");
        table.className = "sql-table";
        var thead = document.createElement("thead");
        var headRow = document.createElement("tr");
        columns.forEach(function (col) {
          var th = document.createElement("th");
          th.textContent = String(col);
          headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);
        var tbody = document.createElement("tbody");
        rows.slice(0, 100).forEach(function (row) {
          var tr = document.createElement("tr");
          columns.forEach(function (col) {
            var td = document.createElement("td");
            var value = row && Object.prototype.hasOwnProperty.call(row, col) ? row[col] : "";
            td.textContent = value == null ? "" : String(value);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        container.appendChild(table);
      }

      function showSqlError(container, message) {
        container.hidden = false;
        container.classList.add("is-error");
        container.setAttribute("data-has-error", "true");
        container.textContent = message;
      }

      var form = document.getElementById("rag-ask-form");
      if (form) {
        var input = document.getElementById("rag-question");
        var button = document.getElementById("rag-ask-submit");
        var results = document.getElementById("rag-results");
        form.addEventListener("submit", function (event) {
          event.preventDefault();
          var question = (input && input.value ? input.value : "").trim();
          if (!question || !results || !button) return;
          button.disabled = true;
          results.hidden = false;
          results.classList.remove("is-error");
          var storeSelect = document.getElementById("rag-store-select");
          var storeKind = storeSelect && storeSelect.value ? String(storeSelect.value) : "local";
          results.textContent = "Searching " + storeKind + "…";
          fetch("/api/rag/ask", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ question: question, storeKind: storeKind }),
          })
            .then(function (response) {
              return response.json().then(function (body) {
                return { ok: response.ok, body: body };
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                results.classList.add("is-error");
                results.textContent = payload.body && payload.body.error
                  ? String(payload.body.error)
                  : "Ask failed.";
                return;
              }
              var answer = payload.body && payload.body.answer ? String(payload.body.answer) : "";
              var sources = payload.body && Array.isArray(payload.body.sources)
                ? payload.body.sources
                : [];
              if (payload.body && payload.body.store) applyVectorStore(payload.body.store);
              results.classList.remove("is-error");
              results.textContent = "";
              var answerNode = document.createElement("div");
              answerNode.textContent = answer;
              results.appendChild(answerNode);
              if (sources.length) {
                var wrap = document.createElement("div");
                wrap.className = "sources";
                wrap.appendChild(document.createTextNode("Sources used"));
                var list = document.createElement("ul");
                sources.forEach(function (source) {
                  var name = source && typeof source === "object"
                    ? String(source.source || "")
                    : String(source);
                  var score = source && typeof source === "object" ? Number(source.score) : NaN;
                  var item = document.createElement("li");
                  var nameNode = document.createElement("span");
                  nameNode.className = "source-name";
                  nameNode.textContent = name;
                  item.appendChild(nameNode);
                  if (isFinite(score)) {
                    var scoreNode = document.createElement("span");
                    scoreNode.className = "source-score";
                    scoreNode.textContent = "relevancy " + score.toFixed(3);
                    item.appendChild(scoreNode);
                  }
                  list.appendChild(item);
                });
                wrap.appendChild(list);
                results.appendChild(wrap);
              }
            })
            .catch(function () {
              results.classList.add("is-error");
              results.textContent =
                "Could not reach the local dashboard server. Keep tfai dashboard running and try again.";
            })
            .finally(function () {
              button.disabled = false;
            });
        });
      }

      function applyVectorStore(store) {
        if (!store) return;
        var pill = document.getElementById("rag-store-pill");
        var panel = document.querySelector('[data-panel="rag"]');
        var kind = store.kind ? String(store.kind) : "local";
        if (pill) pill.textContent = kind === "local" ? "Local index" : String(store.label || kind);
        if (panel) panel.setAttribute("data-vector-store-kind", kind);
        var select = document.getElementById("rag-store-select");
        if (select) {
          var existing = Array.prototype.find.call(select.options, function (opt) {
            return opt.value === kind;
          });
          if (!existing) {
            var option = document.createElement("option");
            option.value = kind;
            option.textContent =
              String(store.label || kind) +
              " — " +
              String(store.endpoint || "") +
              (store.indexName ? " · " + String(store.indexName) : "");
            option.setAttribute("data-endpoint", String(store.endpoint || ""));
            option.setAttribute("data-index", String(store.indexName || ""));
            option.setAttribute("data-label", String(store.label || kind));
            select.appendChild(option);
          } else {
            existing.setAttribute("data-endpoint", String(store.endpoint || ""));
            existing.setAttribute("data-index", String(store.indexName || ""));
            existing.setAttribute("data-label", String(store.label || kind));
            existing.textContent =
              String(store.label || kind) +
              " — " +
              String(store.endpoint || "") +
              (store.indexName ? " · " + String(store.indexName) : "");
          }
          select.value = kind;
        }
      }

      function showVectorStatus(message, ok) {
        var el = document.getElementById("vector-connect-status");
        if (!el) return;
        el.hidden = false;
        el.classList.remove("is-error", "is-ok");
        el.classList.add(ok ? "is-ok" : "is-error");
        el.textContent = message;
      }

      function fillVectorFormFromObject(data) {
        if (!data || typeof data !== "object") return;
        var kindEl = document.getElementById("vector-kind");
        var kind = String(data.kind || data.store || "elasticsearch").toLowerCase();
        if (kindEl) {
          kindEl.value = kind;
          kindEl.dispatchEvent(new Event("change"));
        }
        var localPath = document.getElementById("vector-local-path");
        if (localPath && (data.path || data.endpoint)) localPath.value = String(data.path || data.endpoint);
        var host = document.getElementById("vector-host");
        var port = document.getElementById("vector-port");
        var index = document.getElementById("vector-index");
        var authType = document.getElementById("vector-auth-type");
        var apiKey = document.getElementById("vector-api-key");
        var username = document.getElementById("vector-username");
        var password = document.getElementById("vector-password");
        var tls = document.getElementById("vector-tls");
        if (host && data.host) host.value = String(data.host);
        if (port && (data.port || data.port === 0)) port.value = String(data.port);
        if (index && (data.index || data.indexName)) index.value = String(data.index || data.indexName);
        var auth = data.auth && typeof data.auth === "object" ? data.auth : null;
        var nextAuth = "none";
        if (data.apiKey || (auth && auth.type === "apiKey")) nextAuth = "apiKey";
        else if (data.username || data.password || (auth && auth.type === "basic")) nextAuth = "basic";
        else if (data.authType) nextAuth = String(data.authType);
        if (authType) {
          authType.value = nextAuth;
          authType.dispatchEvent(new Event("change"));
        }
        if (apiKey && (data.apiKey || (auth && auth.apiKey))) apiKey.value = String(data.apiKey || auth.apiKey);
        if (username && (data.username || (auth && auth.username))) username.value = String(data.username || auth.username);
        if (password && (data.password || (auth && auth.password))) password.value = String(data.password || auth.password);
        if (tls) tls.checked = data.tls === true || data.tls === "true";
        var pineKey = document.getElementById("vector-pinecone-api-key");
        var pineHost = document.getElementById("vector-pinecone-host");
        var pineIndex = document.getElementById("vector-pinecone-index");
        if (pineKey && data.apiKey && kind === "pinecone") pineKey.value = String(data.apiKey);
        if (pineHost && (data.host || data.endpoint)) pineHost.value = String(data.host || data.endpoint).replace(/^https?:\\/\\//, "");
        if (pineIndex && (data.index || data.indexName)) pineIndex.value = String(data.index || data.indexName);
        var weavUrl = document.getElementById("vector-weaviate-url");
        var weavKey = document.getElementById("vector-weaviate-api-key");
        var weavColl = document.getElementById("vector-weaviate-collection");
        if (weavUrl && (data.url || data.host || data.endpoint)) weavUrl.value = String(data.url || data.host || data.endpoint);
        if (weavKey && data.apiKey && kind === "weaviate") weavKey.value = String(data.apiKey);
        if (weavColl && (data.collection || data.className || data.index || data.indexName)) {
          weavColl.value = String(data.collection || data.className || data.index || data.indexName);
        }
      }

      function syncVectorAuthRows() {
        var authType = document.getElementById("vector-auth-type");
        var apiRow = document.getElementById("vector-api-key-row");
        var basicRow = document.getElementById("vector-basic-row");
        if (!authType) return;
        var value = authType.value;
        if (apiRow) apiRow.hidden = value !== "apiKey";
        if (basicRow) basicRow.hidden = value !== "basic";
      }

      function syncVectorKindFields() {
        var kindEl = document.getElementById("vector-kind");
        var localFields = document.getElementById("vector-fields-local");
        var esFields = document.getElementById("vector-fields-elasticsearch");
        var pineFields = document.getElementById("vector-fields-pinecone");
        var weavFields = document.getElementById("vector-fields-weaviate");
        var submit = document.getElementById("vector-connect-submit");
        if (!kindEl) return;
        var kind = kindEl.value;
        if (localFields) localFields.hidden = kind !== "local";
        if (esFields) esFields.hidden = kind !== "elasticsearch";
        if (pineFields) pineFields.hidden = kind !== "pinecone";
        if (weavFields) weavFields.hidden = kind !== "weaviate";
        if (submit) {
          submit.disabled = false;
          submit.textContent =
            kind === "local" ? "Save local store" :
            kind === "elasticsearch" ? "Save & test Elasticsearch" :
            kind === "pinecone" ? "Save & test Pinecone" :
            kind === "weaviate" ? "Save & test Weaviate" : "Save store";
        }
        syncVectorAuthRows();
      }

      var kindEl = document.getElementById("vector-kind");
      if (kindEl) {
        kindEl.addEventListener("change", syncVectorKindFields);
        syncVectorKindFields();
      }
      var authTypeEl = document.getElementById("vector-auth-type");
      if (authTypeEl) {
        authTypeEl.addEventListener("change", syncVectorAuthRows);
        syncVectorAuthRows();
      }

      var dropzone = document.getElementById("vector-dropzone");
      var fileInput = document.getElementById("vector-file-input");
      function readVectorFile(file) {
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var parsed = JSON.parse(String(reader.result || "{}"));
            fillVectorFormFromObject(parsed);
            showVectorStatus("Loaded connection fields from " + file.name + ". Review and save.", true);
          } catch (err) {
            showVectorStatus("That file is not valid JSON.", false);
          }
        };
        reader.readAsText(file);
      }
      if (dropzone) {
        ["dragenter", "dragover"].forEach(function (name) {
          dropzone.addEventListener(name, function (event) {
            event.preventDefault();
            dropzone.classList.add("dragover");
          });
        });
        ["dragleave", "drop"].forEach(function (name) {
          dropzone.addEventListener(name, function (event) {
            event.preventDefault();
            dropzone.classList.remove("dragover");
          });
        });
        dropzone.addEventListener("drop", function (event) {
          var files = event.dataTransfer && event.dataTransfer.files;
          if (files && files[0]) readVectorFile(files[0]);
        });
      }
      if (fileInput) {
        fileInput.addEventListener("change", function () {
          if (fileInput.files && fileInput.files[0]) readVectorFile(fileInput.files[0]);
        });
      }

      var vectorForm = document.getElementById("vector-connect-form");
      if (vectorForm) {
        vectorForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var submit = document.getElementById("vector-connect-submit");
          var kind = (document.getElementById("vector-kind") || {}).value || "local";
          var payload = { kind: kind };
          if (kind === "local") {
            payload.path = (document.getElementById("vector-local-path") || {}).value || "";
          } else if (kind === "elasticsearch") {
            payload.host = (document.getElementById("vector-host") || {}).value || "";
            payload.port = (document.getElementById("vector-port") || {}).value || "";
            payload.index = (document.getElementById("vector-index") || {}).value || "";
            payload.authType = (document.getElementById("vector-auth-type") || {}).value || "none";
            payload.apiKey = (document.getElementById("vector-api-key") || {}).value || "";
            payload.username = (document.getElementById("vector-username") || {}).value || "";
            payload.password = (document.getElementById("vector-password") || {}).value || "";
            payload.tls = !!(document.getElementById("vector-tls") || {}).checked;
          } else if (kind === "pinecone") {
            payload.apiKey = (document.getElementById("vector-pinecone-api-key") || {}).value || "";
            payload.host = (document.getElementById("vector-pinecone-host") || {}).value || "";
            payload.index = (document.getElementById("vector-pinecone-index") || {}).value || "";
          } else if (kind === "weaviate") {
            payload.url = (document.getElementById("vector-weaviate-url") || {}).value || "";
            payload.apiKey = (document.getElementById("vector-weaviate-api-key") || {}).value || "";
            payload.collection = (document.getElementById("vector-weaviate-collection") || {}).value || "";
          }
          if (submit) submit.disabled = true;
          showVectorStatus(
            kind === "local" ? "Saving local store…" :
            kind === "pinecone" ? "Connecting and testing Pinecone…" :
            kind === "weaviate" ? "Connecting and testing Weaviate…" :
            "Connecting and testing Elasticsearch…",
            true,
          );
          fetch("/api/rag/vector-store", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })
            .then(function (response) {
              return response.json().then(function (body) {
                return { ok: response.ok, body: body };
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                showVectorStatus(
                  payload.body && payload.body.error ? String(payload.body.error) : "Connect failed.",
                  false,
                );
                return;
              }
              applyVectorStore(payload.body && payload.body.store);
              showVectorStatus("Saved. RAG asks now use this vector store.", true);
            })
            .catch(function () {
              showVectorStatus("Could not reach the dashboard server.", false);
            })
            .finally(function () {
              syncVectorKindFields();
            });
        });
      }

      var disconnectBtn = document.getElementById("vector-disconnect");
      if (disconnectBtn) {
        disconnectBtn.addEventListener("click", function () {
          disconnectBtn.disabled = true;
          fetch("/api/rag/vector-store", { method: "DELETE" })
            .then(function (response) {
              return response.json().then(function (body) {
                return { ok: response.ok, body: body };
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                showVectorStatus(
                  payload.body && payload.body.error ? String(payload.body.error) : "Disconnect failed.",
                  false,
                );
                return;
              }
              applyVectorStore(payload.body && payload.body.store);
              var kindSelect = document.getElementById("vector-kind");
              if (kindSelect) {
                kindSelect.value = "local";
                kindSelect.dispatchEvent(new Event("change"));
              }
              showVectorStatus("Using the local document store again.", true);
            })
            .catch(function () {
              showVectorStatus("Could not reach the dashboard server.", false);
            })
            .finally(function () {
              disconnectBtn.disabled = false;
            });
        });
      }

      var pendingIngestFiles = [];
      function showEtlProgress(message, isError) {
        var el = document.getElementById("etl-ingest-progress");
        if (!el) return;
        el.hidden = false;
        el.classList.toggle("is-error", !!isError);
        el.textContent = message;
      }
      function showEtlResult(message, ok, sources) {
        var el = document.getElementById("etl-ingest-results");
        var summary = document.getElementById("etl-ingest-summary");
        var list = document.getElementById("etl-ingest-document-list");
        if (!el) return;
        el.hidden = false;
        el.classList.remove("is-error", "is-ok");
        el.classList.add(ok ? "is-ok" : "is-error");
        if (summary) summary.textContent = message;
        else el.textContent = message;
        if (!list) return;
        list.innerHTML = "";
        var names = Array.isArray(sources)
          ? sources.map(function (source) { return String(source || "").trim(); }).filter(Boolean)
          : [];
        if (!ok || names.length === 0) {
          list.hidden = true;
          return;
        }
        list.hidden = false;
        names.forEach(function (name, index) {
          var item = document.createElement("li");
          item.setAttribute("data-ingest-document", name);
          var label = document.createElement("span");
          label.className = "etl-doc-label";
          label.textContent = "Document " + String(index + 1);
          item.appendChild(label);
          var value = document.createElement("span");
          value.className = "etl-doc-name";
          value.textContent = name;
          item.appendChild(value);
          list.appendChild(item);
        });
      }
      function fileToBase64(file) {
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () {
            var result = String(reader.result || "");
            var comma = result.indexOf(",");
            resolve(comma >= 0 ? result.slice(comma + 1) : result);
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }
      function queueIngestFiles(fileList) {
        if (!fileList || !fileList.length) return;
        for (var i = 0; i < fileList.length; i += 1) pendingIngestFiles.push(fileList[i]);
        showEtlProgress(pendingIngestFiles.length + " file(s) ready. Preview chunks, or ingest into the active store.", false);
      }
      function hideChunkPreview() {
        var preview = document.getElementById("etl-chunk-preview");
        if (preview) preview.hidden = true;
      }
      function renderChunkPreview(body) {
        var preview = document.getElementById("etl-chunk-preview");
        var meta = document.getElementById("etl-chunk-preview-meta");
        var steps = document.getElementById("etl-pipeline-steps");
        var docs = document.getElementById("etl-chunk-preview-docs");
        if (!preview || !docs) return;
        preview.hidden = false;
        var documents = Array.isArray(body.documents) ? body.documents : [];
        if (meta) {
          meta.textContent =
            String(body.totalChunks || 0) +
            " chunk(s) · embed model " +
            String(body.embedModel || "nomic-embed-text");
        }
        if (steps) {
          steps.innerHTML = "";
          var pipeline = documents[0] && Array.isArray(documents[0].pipeline) ? documents[0].pipeline : [];
          pipeline.forEach(function (step) {
            var li = document.createElement("li");
            li.textContent = String(step);
            steps.appendChild(li);
          });
        }
        docs.innerHTML = "";
        documents.forEach(function (doc) {
          var card = document.createElement("article");
          card.className = "etl-preview-doc";
          card.setAttribute("data-preview-source", String(doc.source || ""));

          var head = document.createElement("div");
          head.className = "etl-preview-doc-head";
          var name = document.createElement("p");
          name.className = "etl-preview-doc-name";
          name.textContent = String(doc.source || "document");
          head.appendChild(name);
          var strategy = document.createElement("p");
          strategy.className = "etl-preview-doc-strategy";
          var s = doc.strategy || {};
          strategy.textContent =
            "Normalize: " +
            String(s.normalizeInto || "text") +
            " · Chunk: " +
            String(s.chunking || "overlap") +
            " · Concern: " +
            String(s.concern || "quality");
          head.appendChild(strategy);
          card.appendChild(head);

          var split = document.createElement("div");
          split.className = "etl-preview-split";

          var left = document.createElement("div");
          left.className = "etl-preview-pane";
          left.setAttribute("data-preview-pane", "current");
          var leftLabel = document.createElement("p");
          leftLabel.className = "etl-preview-pane-label";
          leftLabel.textContent = "Extracted document structure";
          left.appendChild(leftLabel);
          var leftBody = document.createElement("pre");
          leftBody.className = "etl-preview-pane-body";
          leftBody.textContent = String(doc.currentText || "");
          left.appendChild(leftBody);
          split.appendChild(left);

          var right = document.createElement("div");
          right.className = "etl-preview-pane";
          right.setAttribute("data-preview-pane", "embedded");
          var rightLabel = document.createElement("p");
          rightLabel.className = "etl-preview-pane-label";
          rightLabel.textContent = "Chunks ready to embed";
          right.appendChild(rightLabel);
          var list = document.createElement("ul");
          list.className = "etl-preview-chunks";
          (Array.isArray(doc.chunks) ? doc.chunks : []).forEach(function (chunk) {
            var item = document.createElement("li");
            item.className = "etl-preview-chunk";
            item.setAttribute("data-chunk-index", String(chunk.index));
            var chunkMeta = document.createElement("p");
            chunkMeta.className = "etl-preview-chunk-meta";
            var words = typeof chunk.wordCount === "number"
              ? chunk.wordCount
              : String(chunk.text || "").trim().split(/\s+/).filter(Boolean).length;
            var pages = "";
            if (chunk.pageStart) {
              pages = !chunk.pageEnd || chunk.pageStart === chunk.pageEnd
                ? " · Page " + String(chunk.pageStart)
                : " · Pages " + String(chunk.pageStart) + "–" + String(chunk.pageEnd);
            }
            chunkMeta.textContent =
              "#" +
              String(chunk.index) +
              " · " +
              String(words) +
              " words" +
              (chunk.headingPath ? " · Section: " + String(chunk.headingPath) : "") +
              pages;
            item.appendChild(chunkMeta);
            var chunkText = document.createElement("pre");
            chunkText.className = "etl-preview-chunk-text";
            chunkText.textContent = String(chunk.embedText || chunk.text || "");
            item.appendChild(chunkText);
            list.appendChild(item);
          });
          right.appendChild(list);
          split.appendChild(right);

          card.appendChild(split);
          docs.appendChild(card);
        });
      }
      function collectIngestPayload() {
        var url = ((document.getElementById("etl-url") || {}).value || "").trim();
        if (!url && pendingIngestFiles.length === 0) {
          return Promise.reject(new Error("Drop a document or paste a URL first."));
        }
        return Promise.all(
          pendingIngestFiles.map(function (file) {
            return fileToBase64(file).then(function (contentBase64) {
              return {
                fileName: file.name,
                contentType: file.type || "",
                contentBase64: contentBase64,
              };
            });
          }),
        ).then(function (files) {
          return { url: url || undefined, files: files };
        });
      }
      var etlDrop = document.getElementById("etl-dropzone");
      var etlFileInput = document.getElementById("etl-file-input");
      if (etlDrop) {
        ["dragenter", "dragover"].forEach(function (name) {
          etlDrop.addEventListener(name, function (event) {
            event.preventDefault();
            etlDrop.classList.add("dragover");
          });
        });
        ["dragleave", "drop"].forEach(function (name) {
          etlDrop.addEventListener(name, function (event) {
            event.preventDefault();
            etlDrop.classList.remove("dragover");
          });
        });
        etlDrop.addEventListener("drop", function (event) {
          var files = event.dataTransfer && event.dataTransfer.files;
          if (files) queueIngestFiles(files);
        });
      }
      if (etlFileInput) {
        etlFileInput.addEventListener("change", function () {
          if (etlFileInput.files) queueIngestFiles(etlFileInput.files);
        });
      }
      var etlPreviewBtn = document.getElementById("etl-preview-submit");
      if (etlPreviewBtn) {
        etlPreviewBtn.addEventListener("click", function () {
          var previewBtn = etlPreviewBtn;
          previewBtn.disabled = true;
          showEtlProgress("Building chunk preview…", false);
          collectIngestPayload()
            .then(function (payload) {
              return fetch("/api/rag/ingest/preview", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(payload),
              }).then(function (response) {
                return response.json().then(function (body) {
                  return { ok: response.ok, body: body };
                });
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                hideChunkPreview();
                showEtlProgress(payload.body && payload.body.error ? String(payload.body.error) : "Preview failed.", true);
                return;
              }
              renderChunkPreview(payload.body || {});
              showEtlProgress("Preview ready. Compare extracted text with embed chunks, then ingest when ready.", false);
            })
            .catch(function (err) {
              hideChunkPreview();
              var message = err && err.message ? String(err.message) : "Could not reach the dashboard server.";
              showEtlProgress(message, true);
            })
            .finally(function () {
              previewBtn.disabled = false;
            });
        });
      }
      var etlForm = document.getElementById("etl-ingest-form");
      if (etlForm) {
        etlForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var submit = document.getElementById("etl-ingest-submit");
          if (submit) submit.disabled = true;
          showEtlProgress("Preparing ingestion…", false);
          collectIngestPayload()
            .then(function (payload) {
              showEtlProgress("Uploading to ingest pipeline…", false);
              return fetch("/api/rag/ingest", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(payload),
              }).then(function (response) {
                return response.json().then(function (body) {
                  return { ok: response.ok, body: body };
                });
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                showEtlProgress(payload.body && payload.body.error ? String(payload.body.error) : "Ingest failed.", true);
                showEtlResult(payload.body && payload.body.error ? String(payload.body.error) : "Ingest failed.", false, []);
                return;
              }
              pendingIngestFiles = [];
              if (etlFileInput) etlFileInput.value = "";
              var body = payload.body || {};
              var sources = Array.isArray(body.sources) ? body.sources : [];
              var summary =
                "Indexed " +
                String(body.indexed || body.chunkCount || 0) +
                " chunks from " +
                String(sources.length) +
                " source(s) into " +
                String(body.indexName || "Elasticsearch") +
                ".";
              showEtlProgress("Ingestion complete.", false);
              showEtlResult(summary, true, sources);
            })
            .catch(function (err) {
              var message = err && err.message ? String(err.message) : "Could not reach the dashboard server.";
              showEtlProgress(message, true);
              showEtlResult(message, false, []);
            })
            .finally(function () {
              if (submit) submit.disabled = false;
            });
        });
      }

      function showDatabaseStatus(message, ok) {
        var el = document.getElementById("database-config-status");
        if (!el) return;
        el.hidden = false;
        el.classList.toggle("is-error", !ok);
        el.classList.toggle("is-ok", !!ok);
        el.textContent = message;
      }

      function applyDatabaseSummary(database) {
        if (!database) return;
        var pill = document.getElementById("database-active-pill");
        var type = document.getElementById("database-active-type");
        var target = document.getElementById("database-active-target");
        if (pill) pill.textContent = database.label || "Connected";
        if (type) type.textContent = database.label || "—";
        if (target) {
          target.textContent = "";
          var code = document.createElement("code");
          code.textContent = database.target || "—";
          target.appendChild(code);
        }
        var providerMeta = document.getElementById("sql-db-provider");
        if (providerMeta && database.label) providerMeta.textContent = "(" + database.label + ")";
      }

      function syncDatabaseProviderFields() {
        var select = document.getElementById("database-provider-id");
        var id = select ? select.value : "sqlite";
        document.querySelectorAll("[data-db-provider-fields]").forEach(function (node) {
          node.hidden = node.getAttribute("data-db-provider-fields") !== id;
        });
      }

      var dbProviderSelect = document.getElementById("database-provider-id");
      if (dbProviderSelect) {
        dbProviderSelect.addEventListener("change", syncDatabaseProviderFields);
        syncDatabaseProviderFields();
      }

      var dbForm = document.getElementById("database-config-form");
      if (dbForm) {
        dbForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var submit = document.getElementById("database-config-submit");
          var providerId = (document.getElementById("database-provider-id") || {}).value || "sqlite";
          var fields = {};
          var panel = document.querySelector('[data-db-provider-fields="' + providerId + '"]');
          if (panel) {
            panel.querySelectorAll("[data-db-field]").forEach(function (input) {
              fields[input.getAttribute("data-db-field")] = input.value || "";
            });
          }
          if (submit) submit.disabled = true;
          showDatabaseStatus("Testing connection and saving to the plan…", true);
          fetch("/api/database/connector", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ providerId: providerId, fields: fields }),
          })
            .then(function (response) {
              return response.json().then(function (body) {
                return { ok: response.ok, body: body };
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                showDatabaseStatus(payload.body && payload.body.error ? String(payload.body.error) : "Save failed.", false);
                return;
              }
              var body = payload.body || {};
              if (body.database) applyDatabaseSummary(body.database);
              if (body.schema) renderSqlSchema(body.schema);
              showDatabaseStatus("Saved. Ask database and Run SELECT now search this source.", true);
            })
            .catch(function () {
              showDatabaseStatus("Could not reach the dashboard server.", false);
            })
            .finally(function () {
              if (submit) submit.disabled = false;
            });
        });
      }

      function renderSqlSchema(schema) {
        var list = document.getElementById("sql-schema-list");
        var empty = document.getElementById("sql-schema-empty");
        var pathEl = document.getElementById("sql-db-path");
        if (!list || !empty) return;
        list.innerHTML = "";
        if (!schema || !Array.isArray(schema.tables) || schema.tables.length === 0) {
          list.hidden = true;
          empty.hidden = false;
          empty.textContent =
            "No tables listed yet. Save a connection in the database configuration workspace above.";
          return;
        }
        empty.hidden = true;
        list.hidden = false;
        if (pathEl && schema.dbPath) {
          pathEl.textContent = String(schema.dbPath);
          pathEl.setAttribute("data-structured-target", String(schema.dbPath));
        }
        var rawPath = document.getElementById("raw-sql-db-path");
        if (rawPath && schema.dbPath) {
          rawPath.textContent = String(schema.dbPath);
          rawPath.setAttribute("data-structured-target", String(schema.dbPath));
        }
        schema.tables.forEach(function (table) {
          var item = document.createElement("li");
          item.setAttribute("data-table", String(table.name));
          var title = document.createElement("b");
          title.textContent = String(table.name);
          item.appendChild(title);
          var cols = document.createElement("span");
          cols.className = "sql-cols";
          cols.textContent = (table.columns || [])
            .map(function (c) { return String(c.name) + ":" + String(c.type || "?"); })
            .join(", ");
          item.appendChild(cols);
          list.appendChild(item);
        });
      }

      fetch("/api/sql/schema")
        .then(function (response) {
          if (!response.ok) return null;
          return response.json();
        })
        .then(function (schema) {
          if (schema && schema.tables) renderSqlSchema(schema);
        })
        .catch(function () { /* static HTML schema still shown */ });

      var sqlForm = document.getElementById("sql-ask-form");
      if (sqlForm) {
        var sqlInput = document.getElementById("sql-question");
        var sqlButton = document.getElementById("sql-ask-submit");
        var sqlResults = document.getElementById("sql-results");
        sqlForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var question = (sqlInput && sqlInput.value ? sqlInput.value : "").trim();
          if (!question || !sqlResults || !sqlButton) return;
          sqlButton.disabled = true;
          sqlResults.hidden = false;
          sqlResults.classList.remove("is-error");
          sqlResults.removeAttribute("data-has-error");
          sqlResults.textContent = "Generating SQL and running query…";
          fetch("/api/sql/ask", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ question: question }),
          })
            .then(function (response) {
              return response.json().then(function (body) {
                return { ok: response.ok, body: body };
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                showSqlError(
                  sqlResults,
                  payload.body && payload.body.error ? String(payload.body.error) : "SQL ask failed.",
                );
                return;
              }
              sqlResults.classList.remove("is-error");
              sqlResults.removeAttribute("data-has-error");
              sqlResults.textContent = "";
              var sqlUsed = document.createElement("div");
              sqlUsed.className = "sql-used";
              sqlUsed.textContent = "SQL: " + String(payload.body.sql || "");
              sqlResults.appendChild(sqlUsed);
              var columns = payload.body && Array.isArray(payload.body.columns) ? payload.body.columns : [];
              var rows = payload.body && Array.isArray(payload.body.rows) ? payload.body.rows : [];
              paintSqlTable(sqlResults, columns, rows);
              if (payload.body && payload.body.answer) {
                var answer = document.createElement("p");
                answer.className = "sql-answer";
                answer.textContent = String(payload.body.answer);
                sqlResults.appendChild(answer);
              }
            })
            .catch(function () {
              showSqlError(
                sqlResults,
                "Could not reach the local dashboard server. Keep tfai dashboard running and try again.",
              );
            })
            .finally(function () {
              sqlButton.disabled = false;
            });
        });
      }

      var rawForm = document.getElementById("raw-sql-form");
      if (rawForm) {
        var rawInput = document.getElementById("raw-sql-input");
        var rawButton = document.getElementById("raw-sql-submit");
        var rawResults = document.getElementById("raw-sql-results");
        rawForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var sql = (rawInput && rawInput.value ? rawInput.value : "").trim();
          if (!sql || !rawResults || !rawButton) return;
          rawButton.disabled = true;
          rawResults.hidden = false;
          rawResults.classList.remove("is-error");
          rawResults.removeAttribute("data-has-error");
          rawResults.textContent = "Running SQL…";
          fetch("/api/sql/raw", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sql: sql }),
          })
            .then(function (response) {
              return response.json().then(function (body) {
                return { ok: response.ok, body: body };
              });
            })
            .then(function (payload) {
              if (!payload.ok) {
                showSqlError(
                  rawResults,
                  payload.body && payload.body.error
                    ? String(payload.body.error)
                    : "Raw SQL failed.",
                );
                return;
              }
              rawResults.classList.remove("is-error");
              rawResults.removeAttribute("data-has-error");
              rawResults.textContent = "";
              var sqlUsed = document.createElement("div");
              sqlUsed.className = "sql-used";
              sqlUsed.textContent = "SQL: " + String(payload.body.sql || "");
              rawResults.appendChild(sqlUsed);
              var columns = payload.body && Array.isArray(payload.body.columns) ? payload.body.columns : [];
              var rows = payload.body && Array.isArray(payload.body.rows) ? payload.body.rows : [];
              paintSqlTable(rawResults, columns, rows);
            })
            .catch(function () {
              showSqlError(
                rawResults,
                "Could not reach the local dashboard server. Keep tfai dashboard running and try again.",
              );
            })
            .finally(function () {
              rawButton.disabled = false;
            });
        });
      }

    })();
  </script>
</body>
</html>
`;
}
