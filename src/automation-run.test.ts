import assert from "node:assert/strict";
import test from "node:test";
import { templatesFor } from "./automation.js";
import { dryRunGraph } from "./automation-run.js";
import { loadCatalog } from "./catalog.js";
import { FIREWORKS_CHAT_URL, saveInferenceKeys } from "./inference.js";
import { parts } from "./test-fixtures.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Workspace } from "./types.js";

const catalog = loadCatalog();

function workspace(
  businessType: Workspace["businessType"],
  mode: Workspace["mode"] = "quick",
  services: string[] = [],
): Workspace {
  return {
    version: 1,
    name: "Northside",
    businessType,
    mode,
    createdAt: "2026-12-13T12:00:00.000Z",
    updatedAt: "2026-12-13T12:00:00.000Z",
    catalogVersion: 1,
    connectors: [],
    services,
  };
}

test("inbox dry run drafts, asks records, and stops for approval", async () => {
  const graph = templatesFor(workspace("retail", "quick", ["inbox-triage"]), catalog)[0];
  assert.ok(graph);
  let asked = "";
  const result = await dryRunGraph({
    catalog,
    graph,
    chat: async () => ({
      text: "We can do Tuesday.",
      summary: "We can do Tuesday.",
      profileRequested: "private",
      profileUsed: "private",
      note: "Private model on this machine wrote the draft.",
    }),
    knowledge: async (kind, question) => {
      assert.equal(kind, "rag");
      asked = question;
      return "Open 9 to 5.";
    },
  });
  const decisions = result.trace.map((step) => step.decision).join("\n");
  assert.match(decisions, /Started from New Gmail/);
  assert.match(decisions, /Private model on this machine wrote the draft/);
  assert.match(decisions, /Ask records answered from records/);
  assert.match(decisions, /Waiting at Wait to send before anything is sent/);
  assert.equal(asked, "Can I come in Tuesday afternoon?");
  assert.match(result.trace.find((step) => step.kind === "knowledge")?.detail ?? "", /Open 9 to 5/);
});

test("front desk dry run follows the open slot and does not call the vendor", async () => {
  const graph = templatesFor(workspace("hospitality", "quick", ["agentic-frontdesk"]), catalog)[0];
  assert.ok(graph);
  const result = await dryRunGraph({
    catalog,
    graph,
    chat: async (input) => ({
      text: "Tuesday at 2 works.",
      summary: "Tuesday at 2 works.",
      profileRequested: input.profile,
      profileUsed: input.profile,
      note: "Private model on this machine wrote the draft.",
    }),
  });
  const decisions = result.trace.map((step) => step.decision).join("\n");
  assert.match(decisions, /Tuesday 2:00pm/);
  assert.match(decisions, /yes arrow/);
  assert.match(decisions, /Waiting at Wait to text before anything is sent/);
  assert.doesNotMatch(decisions, /Ask the owner/);
  assert.equal(result.trace.some((step) => step.decision.includes("Nothing was sent.")), false);
});

test("a send tool is described and not executed", async () => {
  const result = await dryRunGraph({
    catalog,
    graph: {
      version: 1,
      id: "send-mail",
      name: "Send mail",
      nodes: [
        { id: "start", kind: "trigger", label: "New Gmail", x: 0, y: 0, providerId: "gmail", event: "message" },
        { id: "mail", kind: "tool", label: "Gmail", x: 20, y: 0, providerId: "gmail", action: "send" },
      ],
      edges: [{ id: "e1", from: "start", to: "mail" }],
      updatedAt: "2026-12-13T12:00:00.000Z",
    },
  });
  assert.match(result.trace.map((step) => step.decision).join("\n"), /Would send via Gmail. Nothing was sent/);
});

test("if/then follows the no arrow when the slot is not open", async () => {
  const result = await dryRunGraph({
    catalog,
    graph: {
      version: 1,
      id: "closed-slot",
      name: "Closed",
      nodes: [
        { id: "start", kind: "trigger", label: "Start", x: 0, y: 0, event: "manual" },
        { id: "slot", kind: "condition", label: "Slot open?", x: 10, y: 0, whenField: "availability", whenEquals: "open" },
        { id: "yes", kind: "approval", label: "Wait to text", x: 20, y: 0 },
        { id: "no", kind: "approval", label: "Ask the owner", x: 20, y: 40 },
      ],
      edges: [
        { id: "e1", from: "start", to: "slot" },
        { id: "e2", from: "slot", to: "yes", when: "yes" },
        { id: "e3", from: "slot", to: "no", when: "no" },
      ],
      updatedAt: "2026-12-13T12:00:00.000Z",
    },
  });
  const decisions = result.trace.map((step) => step.decision).join("\n");
  assert.match(decisions, /no arrow/);
  assert.match(decisions, /Ask the owner/);
  assert.doesNotMatch(decisions, /Wait to text/);
});

test("frontier dry run keeps provider reasoning out of the trace", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-run-"));
  const secret = parts("fw_", "live_", "reasoningkey123");
  try {
    await saveInferenceKeys(cwd, { fireworksApiKey: secret });
    const graph = templatesFor(workspace("hospitality", "quick", ["agentic-frontdesk"]), catalog)[0];
    assert.ok(graph);
    const agent = graph.nodes.find((node) => node.id === "draft");
    assert.ok(agent);
    agent.modelProfile = "frontier";
    const urls: string[] = [];
    const result = await dryRunGraph({
      cwd,
      catalog,
      graph,
      fetchImpl: async (input, init) => {
        const url = String(input);
        urls.push(url);
        if (url === FIREWORKS_CHAT_URL) {
          const body = JSON.parse(String(init?.body)) as { reasoning_effort?: string };
          assert.equal(body.reasoning_effort, "medium");
          assert.equal(JSON.stringify(init).includes(secret), true);
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "Offer Tuesday at 2.", reasoning_content: "HIDDEN CHAIN OF THOUGHT" } }],
            }),
            { status: 200 },
          );
        }
        throw new Error(`unexpected ${url}`);
      },
    });
    const rendered = JSON.stringify(result);
    assert.match(rendered, /Frontier model wrote the draft/);
    assert.match(rendered, /Offer Tuesday at 2/);
    assert.equal(rendered.includes("HIDDEN CHAIN OF THOUGHT"), false);
    assert.equal(rendered.includes(secret), false);
    assert.equal(urls.includes(FIREWORKS_CHAT_URL), true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
