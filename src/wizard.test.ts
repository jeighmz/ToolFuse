import assert from "node:assert/strict";
import test from "node:test";
import { loadCatalog } from "./catalog.js";
import { serviceChoices, softwareChoices, wizardSuggestion } from "./wizard.js";

const catalog = loadCatalog();

test("wizard software choices omit Gmail", () => {
  const options = softwareChoices(catalog, ["gmail", "stripe"], "quick", true);
  assert.equal(options.some((option) => option.value === "gmail"), false);
  assert.equal(options.some((option) => option.value === "stripe"), true);
});

test("wizard service choices omit inbox and agent services but keep RAG", () => {
  const options = serviceChoices(catalog, ["inbox-triage", "agentic-frontdesk", "rag"], "quick", true);
  assert.deepEqual(
    options.map((option) => option.value),
    ["rag"],
  );
  assert.equal(options[0]?.hint.includes("suggested"), true);
});

test("wizard suggestions drop Gmail and agent/inbox services for every business type", () => {
  for (const type of ["local-service", "professional", "retail", "hospitality", "other"] as const) {
    const suggestion = wizardSuggestion(type, "quick");
    assert.equal(suggestion.software.includes("gmail"), false, type);
    assert.equal(suggestion.services.includes("inbox-triage"), false, type);
    assert.equal(suggestion.services.includes("agentic-frontdesk"), false, type);
  }
  assert.deepEqual(wizardSuggestion("professional", "quick").services, ["rag"]);
  assert.deepEqual(wizardSuggestion("hospitality", "quick").services, ["rag"]);
  assert.deepEqual(wizardSuggestion("local-service", "quick").services, ["rag"]);
  assert.deepEqual(wizardSuggestion("retail", "quick").software, ["shopify", "stripe"]);
  assert.equal(wizardSuggestion("professional", "quick").software.includes("google-calendar"), true);
});
