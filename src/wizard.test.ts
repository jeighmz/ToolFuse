import assert from "node:assert/strict";
import test from "node:test";
import { loadCatalog } from "./catalog.js";
import { serviceChoices, softwareChoices, wizardSuggestion } from "./wizard.js";

const catalog = loadCatalog();

const BUSINESS_OPS_SOFTWARE = [
  "slack",
  "square",
  "twilio",
  "webflow",
  "wordpress",
  "stripe",
  "shopify",
  "quickbooks",
  "hubspot",
  "salesforce",
  "gmail",
  "google-calendar",
  "calendly",
] as const;

test("wizard software choices are Notion and Airtable only", () => {
  const options = softwareChoices(catalog, ["gmail", "stripe", "notion", "airtable"], "quick", true);
  assert.deepEqual(
    options.map((option) => option.value).sort(),
    ["airtable", "notion"],
  );
  for (const id of BUSINESS_OPS_SOFTWARE) {
    assert.equal(options.some((option) => option.value === id), false, id);
  }
  assert.equal(options.find((option) => option.value === "notion")?.hint.includes("suggested"), true);
  assert.equal(options.find((option) => option.value === "airtable")?.hint.includes("suggested"), true);
});

test("wizard service choices omit inbox and agent services but keep RAG", () => {
  const options = serviceChoices(catalog, ["inbox-triage", "agentic-frontdesk", "rag"], "quick", true);
  assert.deepEqual(
    options.map((option) => option.value),
    ["rag"],
  );
  assert.equal(options[0]?.hint.includes("suggested"), true);
});

test("wizard suggestions keep only data sources and RAG for every business type", () => {
  for (const type of ["local-service", "professional", "retail", "hospitality", "other"] as const) {
    const suggestion = wizardSuggestion(type, "quick");
    for (const id of suggestion.software) {
      assert.ok(id === "notion" || id === "airtable", `${type} software ${id}`);
    }
    for (const id of BUSINESS_OPS_SOFTWARE) {
      assert.equal(suggestion.software.includes(id), false, `${type} still has ${id}`);
    }
    assert.equal(suggestion.services.includes("inbox-triage"), false, type);
    assert.equal(suggestion.services.includes("agentic-frontdesk"), false, type);
  }
  assert.deepEqual(wizardSuggestion("professional", "quick").services, ["rag"]);
  assert.deepEqual(wizardSuggestion("hospitality", "quick").services, ["rag"]);
  assert.deepEqual(wizardSuggestion("local-service", "quick").services, ["rag"]);
  assert.deepEqual(wizardSuggestion("retail", "quick").software, ["airtable", "notion"]);
  assert.deepEqual(wizardSuggestion("professional", "quick").software, ["notion", "airtable"]);
  assert.deepEqual(wizardSuggestion("other", "quick").software, []);
});
