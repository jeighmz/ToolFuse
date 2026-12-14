import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildPalette,
  connectAutomationProvider,
  listAutomations,
  parseAutomationGraph,
  saveAutomation,
  templatesFor,
} from "./automation.js";
import { loadCatalog } from "./catalog.js";
import { containsSecretLike } from "./redact.js";
import { renderDashboardHtml } from "./dashboard-html.js";
import { parts } from "./test-fixtures.ts";
import { saveWorkspace } from "./store.js";
import type { Workspace } from "./types.js";

const catalog = loadCatalog();

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    version: 1,
    name: "Northside",
    businessType: "professional",
    mode: "quick",
    createdAt: "2026-12-13T12:00:00.000Z",
    updatedAt: "2026-12-13T12:00:00.000Z",
    catalogVersion: 1,
    connectors: [
      { providerId: "sqlite", status: "ready", fields: { filePath: "./shop.db" }, formatOk: true },
      { providerId: "stripe", status: "ready", fields: { secretKey: parts("rk_", "test_", "palettekey123") }, formatOk: true },
      { providerId: "gmail", status: "pending-oauth", fields: {}, formatOk: null },
      { providerId: "shopify", status: "skipped", fields: {}, formatOk: null },
    ],
    services: ["rag"],
    ...overrides,
  };
}

test("palette lights connected tools and dims the rest", () => {
  const items = buildPalette(catalog, workspace());
  const stripe = items.find((item) => item.providerId === "stripe");
  const gmail = items.find((item) => item.providerId === "gmail");
  const shopify = items.find((item) => item.providerId === "shopify");
  const sqlite = items.find((item) => item.providerId === "sqlite");
  const rag = items.find((item) => item.id === "knowledge:rag");
  const sql = items.find((item) => item.id === "knowledge:sql");
  const condition = items.find((item) => item.id === "logic:condition");
  assert.equal(stripe?.state, "lit");
  assert.equal(stripe?.group, "payments");
  assert.equal(gmail?.state, "dimmed");
  assert.equal(gmail?.connect?.auth, "oauth");
  assert.equal(shopify?.state, "dimmed");
  assert.equal(sqlite?.state, "lit");
  assert.equal(sqlite?.group, "records");
  assert.equal(rag?.state, "lit");
  assert.equal(sql?.state, "lit");
  assert.equal(condition?.state, "lit");
  assert.ok(items.findIndex((item) => item.providerId === "gmail") < items.findIndex((item) => item.providerId === "twilio"));
  assert.ok(items.findIndex((item) => item.providerId === "stripe") < items.findIndex((item) => item.providerId === "shopify"));
  assert.equal(JSON.stringify(items).includes(parts("rk_", "test_", "palettekey123")), false);
});

test("palette and dashboard omit example connection strings that look like secrets", () => {
  const bare = workspace({ connectors: [], services: [], businessType: "other" });
  assert.equal(containsSecretLike(JSON.stringify(buildPalette(catalog, bare))), false);
  const html = renderDashboardHtml(bare, catalog);
  assert.equal(containsSecretLike(html), false);
  assert.doesNotMatch(html, /data-section="automations"/);
  assert.doesNotMatch(html, /user:password@/);
});

test("knowledge stays dimmed until a database or vector store is ready", () => {
  const bare = workspace({ connectors: [], services: [] });
  const items = buildPalette(catalog, bare);
  assert.equal(items.find((item) => item.id === "knowledge:rag")?.state, "dimmed");
  assert.equal(items.find((item) => item.id === "knowledge:sql")?.state, "dimmed");
  const withStore = buildPalette(catalog, bare, { ragReady: true });
  assert.equal(withStore.find((item) => item.id === "knowledge:rag")?.state, "lit");
  assert.equal(withStore.find((item) => item.id === "knowledge:sql")?.state, "dimmed");
});

test("templates stay empty for current recommendations and follow staged inbox/agents services", () => {
  assert.deepEqual(templatesFor(workspace(), catalog), []);
  assert.deepEqual(templatesFor(workspace({ businessType: "retail" }), catalog), []);
  assert.deepEqual(templatesFor(workspace({ businessType: "hospitality" }), catalog), []);
  assert.deepEqual(templatesFor(workspace({ mode: "custom" }), catalog), []);
  const retail = templatesFor(workspace({ businessType: "retail", services: ["rag", "inbox-triage"] }), catalog);
  assert.deepEqual(retail.map((graph) => graph.id), ["inbox-draft"]);
  const hospitality = templatesFor(workspace({ businessType: "hospitality", services: ["agentic-frontdesk"] }), catalog);
  assert.deepEqual(hospitality.map((graph) => graph.id), ["front-desk"]);
  for (const graph of [...hospitality, ...retail]) {
    const parsed = parseAutomationGraph(graph, catalog);
    assert.equal(parsed.nodes.length > 0, true);
  }
  const front = hospitality[0];
  assert.ok(front);
  const agent = front.nodes.find((node) => node.id === "draft");
  assert.deepEqual(agent?.allowedToolIds, ["cal"]);
  assert.equal(front.nodes.some((node) => node.kind === "condition"), true);
  assert.equal(front.nodes.some((node) => node.kind === "approval"), true);
});

test("graph validation rejects unknown tools and agents that point off the canvas", () => {
  assert.throws(
    () =>
      parseAutomationGraph(
        {
          version: 1,
          id: "bad-tool",
          name: "Bad",
          nodes: [{ id: "t", kind: "tool", label: "Nope", x: 1, y: 1, providerId: "not-a-tool", action: "read" }],
          edges: [],
        },
        catalog,
      ),
    /catalog/,
  );
  assert.throws(
    () =>
      parseAutomationGraph(
        {
          version: 1,
          id: "bad-agent",
          name: "Bad agent",
          nodes: [
            { id: "ask", kind: "knowledge", label: "Ask", x: 1, y: 1, knowledge: "rag" },
            {
              id: "bot",
              kind: "agent",
              label: "Bot",
              x: 2,
              y: 2,
              allowedToolIds: ["ask"],
              modelProfile: "private",
              goal: "Draft a reply.",
              stopWhen: "Stop after one draft.",
            },
          ],
          edges: [],
        },
        catalog,
      ),
    /same canvas/,
  );
  assert.throws(
    () =>
      parseAutomationGraph(
        {
          version: 1,
          id: "secret-name",
          name: "Secret",
          nodes: [{ id: "s", kind: "trigger", label: parts("sk_", "live_", "dashboardhtmlsecret123"), x: 0, y: 0 }],
          edges: [],
        },
        catalog,
      ),
    /saved key/,
  );
});

test("automations round-trip under .tfai/automations without secrets in the file name", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-auto-"));
  try {
    const graph = templatesFor(workspace({ businessType: "retail", services: ["inbox-triage"] }), catalog)[0];
    assert.ok(graph);
    const saved = await saveAutomation(cwd, catalog, graph);
    const file = path.join(cwd, ".tfai", "automations", `${saved.id}.json`);
    const info = await stat(file);
    assert.equal(info.mode & 0o777, 0o600);
    const listed = await listAutomations(cwd, catalog);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.name, "Inbox drafts");
    const raw = await readFile(file, "utf8");
    assert.equal(raw.includes(parts("rk_", "test_", "palettekey123")), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("connecting a tool lights it and never returns the key", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-connect-"));
  const secret = parts("rk_", "test_", "connectkey123");
  try {
    await saveWorkspace(cwd, workspace({ connectors: [] }));
    const sqlite = await connectAutomationProvider(cwd, catalog, {
      providerId: "sqlite",
      fields: { filePath: "./data/shop.db" },
    });
    assert.equal(sqlite.state, "lit");
    assert.equal(JSON.stringify(sqlite).includes("./data/shop.db"), false);
    await assert.rejects(
      () => connectAutomationProvider(cwd, catalog, { providerId: "stripe", fields: { secretKey: "nope" } }),
      /usual shape/,
    );
    const stripe = await connectAutomationProvider(cwd, catalog, {
      providerId: "stripe",
      fields: { secretKey: secret },
    });
    assert.equal(stripe.state, "lit");
    assert.equal(JSON.stringify(stripe).includes(secret), false);
    const gmail = await connectAutomationProvider(cwd, catalog, { providerId: "gmail" });
    assert.equal(gmail.state, "dimmed");
    assert.match(gmail.message, /sign-in/i);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
