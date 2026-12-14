import assert from "node:assert/strict";
import test from "node:test";
import { findProvider, loadCatalog } from "./catalog.js";
import { RECOMMENDATIONS, STRUCTURED_DATABASES, STRUCTURED_SPREADSHEETS } from "./recommendations.js";
import { parts } from "./test-fixtures.ts";

test("catalog references resolve and docs URLs are public https", () => {
  const catalog = loadCatalog();
  const ids = new Set(catalog.providers.map((provider) => provider.id));
  assert.ok(catalog.providers.length >= 20);
  assert.equal(catalog.services.length, 1);
  assert.equal(catalog.bundles.length, 1);
  assert.equal(catalog.services[0]?.id, "rag");
  assert.equal(catalog.bundles[0]?.id, "rag");
  const ragService = catalog.services[0]!;
  const ragBundle = catalog.bundles[0]!;
  assert.match(ragService.label, /Ask documents/);
  assert.match(ragService.hint, /showcase/i);
  assert.equal(ragBundle.useCase, "RAG");
  assert.match(ragBundle.label, /Ask documents/);
  assert.match(ragBundle.hint, /showcase/i);
  for (const bundle of catalog.bundles) {
    for (const serviceId of bundle.serviceIds) {
      assert.ok(
        catalog.services.some((service) => service.id === serviceId),
        `${bundle.id} → ${serviceId}`,
      );
    }
  }
  for (const provider of catalog.providers) {
    assert.ok(provider.docsUrl.startsWith("https://"), provider.id);
    assert.ok(provider.docMarkers.length > 0, provider.id);
  }
  for (const service of catalog.services) {
    for (const need of service.needs) {
      for (const id of need.anyOf) {
        assert.ok(ids.has(id), `${service.id} needs unknown provider ${id}`);
      }
    }
  }
  assert.deepEqual(
    STRUCTURED_DATABASES.map((entry) => entry.id),
    ["postgres", "mongodb", "cosmos", "firestore", "mysql"],
  );
  for (const entry of STRUCTURED_DATABASES) assert.ok(ids.has(entry.id), entry.id);
  assert.deepEqual(
    STRUCTURED_SPREADSHEETS.map((entry) => entry.id),
    ["excel", "sheets"],
  );
  for (const entry of STRUCTURED_SPREADSHEETS) assert.ok(ids.has(entry.id), entry.id);
  for (const [business, suggestion] of Object.entries(RECOMMENDATIONS)) {
    assert.ok(ids.has(suggestion.database), business);
    for (const id of suggestion.databaseAlternatives) {
      assert.ok(ids.has(id), `${business} alternative ${id}`);
    }
    for (const id of suggestion.software) assert.ok(ids.has(id), `${business} software ${id}`);
    for (const id of suggestion.services) {
      assert.ok(
        catalog.services.some((service) => service.id === id),
        `${business} service ${id}`,
      );
    }
  }
});

test("credential patterns accept the usual shapes", () => {
  const catalog = loadCatalog();
  const samples: Record<string, string> = {
    "postgres.connectionString": parts("postgres", "://", "user", ":", "pass", "word", "@", "localhost:5432/app"),
    "mysql.connectionString": parts("mysql", "://", "user", ":", "pass", "word", "@", "localhost:3306/app"),
    "supabase.connectionString": parts(
      "postgresql",
      "://",
      "postgres.ref",
      ":",
      "pass",
      "word",
      "@",
      "aws-0.pooler.supabase.com:5432/postgres",
    ),
    "mongodb.connectionString": parts(
      "mongodb+srv",
      "://",
      "user",
      ":",
      "pass",
      "word",
      "@",
      "cluster.example.net/app",
    ),
    "cosmos.endpoint": "https://northside.documents.azure.com",
    "cosmos.accountKey": `${"A".repeat(40)}==`,
    "firestore.projectId": "northside-dental",
    "firestore.serviceAccountPath": "./secrets/firestore-admin.json",
    "excel.filePath": "./books/orders.xlsx",
    "sheets.spreadsheetId": "https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit",
    "sheets.serviceAccountPath": "./secrets/sheets-reader.json",
    "firebase.serviceAccountPath": "./secrets/firebase-admin.json",
    "stripe.secretKey": parts("rk_", "test_", "abc123XYZ"),
    "shopify.adminAccessToken": parts("shpat_", "abc123"),
    "shopify.shopDomain": "northside.myshopify.com",
    "hubspot.privateAppToken": parts("pat-na1-", "abc"),
    "slack.botToken": parts("xoxb-", "123-abc"),
    "twilio.accountSid": `AC${"a".repeat(32)}`,
    "calendly.personalAccessToken": parts("eyJ", "hbGciOiJIUzI1NiJ9.payload"),
    "notion.integrationSecret": parts("ntn_", "abc123"),
    "airtable.personalAccessToken": parts("pat", "ABCDEFGHIJKLMNOP"),
    "wordpress.siteUrl": "https://example.com",
  };
  for (const [key, sample] of Object.entries(samples)) {
    const [providerId, fieldId] = key.split(".");
    const provider = findProvider(catalog, providerId ?? "");
    assert.ok(provider, providerId);
    assert.equal(provider.auth.type, "fields");
    if (provider.auth.type !== "fields") continue;
    const field = provider.auth.fields.find((entry) => entry.id === fieldId);
    assert.ok(field?.pattern, key);
    assert.match(sample, new RegExp(field.pattern));
  }

  const firebase = findProvider(catalog, "firebase");
  assert.equal(firebase?.auth.type, "fields");
  if (firebase?.auth.type === "fields") {
    const field = firebase.auth.fields[0];
    assert.ok(field?.pattern);
    assert.doesNotMatch('{ "type": "service_account" }', new RegExp(field.pattern));
  }
});
