import assert from "node:assert/strict";
import test from "node:test";
import { renderHelp, usage } from "./help.js";

test("renderHelp opens with TLDR then full descriptions", () => {
  const text = renderHelp();
  const tldr = text.indexOf("\nTLDR\n");
  const full = text.indexOf("\nFull descriptions\n");
  assert.ok(tldr > 0, "expected a TLDR section");
  assert.ok(full > tldr, "Full descriptions must follow TLDR");

  const tldrBody = text.slice(tldr, full);
  assert.match(tldrBody, /tfai\s+Guided setup wizard/);
  assert.match(tldrBody, /tfai plan\s+Status of tools/);
  assert.match(tldrBody, /--source files\s+RAG from markdown/);
  assert.match(tldrBody, /--source sqlite\s+RAG from a SQLite/);
  assert.doesNotMatch(tldrBody, /Requires a workspace/);
  assert.doesNotMatch(tldrBody, /Nothing is published/);
});

test("renderHelp covers every major command and RAG source flags", () => {
  const text = renderHelp();
  for (const needle of [
    "TLDR",
    "Full descriptions",
    "tfai help",
    "-h, --help",
    "tfai plan",
    "tfai dashboard",
    "tfai test",
    "tfai catalog",
    "tfai catalog refresh",
    "tfai rag ingest",
    "tfai rag ask",
    "tfai rag demo",
    "tfai sql schema",
    "tfai sql ask",
    "Text-to-SQL",
    "--source files",
    "--source sqlite",
    "npm run seed:shoes",
    "non-technical",
    "Setup wizard",
    "Plan and status",
    "Local Q&A (RAG) — showcase",
  ]) {
    assert.match(text, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.ok(text.length > 2000, "full help should be longer than a one-liner list");
});

test("renderHelp frames Ask documents as the retained RAG showcase on the query workspace", () => {
  const text = renderHelp();
  assert.match(text, /Ask documents \(RAG\) is the retained showcase/);
  assert.match(text, /quick links frame RAG/);
  assert.match(text, /query workspace → Ask\s+documents or Ask database/);
  assert.match(text, /ETL loading \(connect a vector store/);
  assert.match(text, /Ask documents is ToolFuse's retained showcase/);
  assert.match(text, /Same capability as query workspace → Ask documents/);
  assert.doesNotMatch(text, /bundle status|Account, readiness|AI jobs/);
});

test("usage stays short and points at full help", () => {
  const text = usage();
  assert.match(text, /tfai help/);
  assert.match(text, /Ask documents showcase/);
  assert.match(text, /tfai rag demo\s+Showcase local Q&A demo/);
  assert.ok(text.length < renderHelp().length);
});
