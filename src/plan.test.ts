import assert from "node:assert/strict";
import test from "node:test";
import { assess, renderPlan } from "./plan.js";
import { parts } from "./test-fixtures.ts";
import type { Catalog, Workspace } from "./types.js";

const secret = parts("sk_", "live_", "planredactionvalue123");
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
      credentialHint: "Use the database URL.",
      docMarkers: ["connection string"],
      auth: {
        type: "fields",
        fields: [{ id: "connectionString", label: "Database URL", kind: "secret", hint: "url" }],
      },
    },
    {
      id: "twilio",
      label: "Twilio",
      hint: "phone and SMS",
      group: "software",
      docsUrl: "https://example.com/twilio",
      credentialHint: "Console home.",
      docMarkers: ["Account SID"],
      auth: {
        type: "fields",
        fields: [{ id: "authToken", label: "Auth token", kind: "secret", hint: "token" }],
      },
    },
    {
      id: "google-calendar",
      label: "Google Calendar",
      hint: "appointments",
      group: "software",
      docsUrl: "https://example.com/calendar",
      credentialHint: "Google sign-in.",
      docMarkers: ["OAuth"],
      auth: { type: "oauth", note: "Sign-in is a later phase." },
    },
  ],
  services: [
    {
      id: "rag",
      label: "Answer from your own records",
      hint: "RAG over a database or docs",
      needs: [{ label: "a database or a doc source", anyOf: ["postgres"] }],
    },
    {
      id: "agentic-frontdesk",
      label: "Front desk agent",
      hint: "book, answer, and route customers",
      needs: [
        { label: "a calendar or booking tool", anyOf: ["google-calendar"] },
        { label: "a way to reach customers", anyOf: ["twilio"] },
      ],
    },
  ],
};

function workspace(): Workspace {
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
        fields: { connectionString: databaseUrl, secretKey: secret },
        formatOk: false,
      },
      { providerId: "twilio", status: "skipped", fields: {}, formatOk: null },
      { providerId: "google-calendar", status: "pending-oauth", fields: {}, formatOk: null },
    ],
    services: ["rag", "agentic-frontdesk"],
  };
}

test("plan shows readiness without echoing secrets", () => {
  const text = renderPlan(workspace(), catalog, null);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes(databaseUrl), false);
  assert.equal(text.includes(parts("super", "secret", "password")), false);
  assert.match(text, /Northside Dental · Local service/);
  assert.match(text, /! {2}Postgres {2,}key on file · format looks off/);
  assert.match(text, /~ {2}Twilio {2,}on the plan · no key yet/);
  assert.match(text, /~ {2}Google Calendar {2,}sign-in later/);
  assert.match(text, /Answer from your own records {2,}ready to stage/);
  assert.match(text, /Front desk agent {2,}waiting · Google Calendar sign-in; Twilio key/);
  assert.match(text, /not checked yet/);
  assert.equal(assess(workspace(), catalog).readyServices, 1);
  assert.equal(assess(workspace(), catalog).waitingServices, 1);
});
