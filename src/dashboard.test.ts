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
    {
      id: "twilio",
      label: "Twilio",
      hint: "phone",
      group: "software",
      docsUrl: "https://example.com/twilio",
      credentialHint: "sid",
      docMarkers: ["Account SID"],
      auth: { type: "fields", fields: [{ id: "authToken", label: "Auth token", kind: "secret", hint: "token" }] },
    },
    {
      id: "google-calendar",
      label: "Google Calendar",
      hint: "appointments",
      group: "software",
      docsUrl: "https://example.com/calendar",
      credentialHint: "oauth",
      docMarkers: ["OAuth"],
      auth: { type: "oauth", note: "later" },
    },
    {
      id: "gmail",
      label: "Gmail",
      hint: "email",
      group: "software",
      docsUrl: "https://example.com/gmail",
      credentialHint: "oauth",
      docMarkers: ["OAuth"],
      auth: { type: "oauth", note: "later" },
    },
    {
      id: "slack",
      label: "Slack",
      hint: "chat",
      group: "software",
      docsUrl: "https://example.com/slack",
      credentialHint: "token",
      docMarkers: ["xoxb"],
      auth: { type: "fields", fields: [{ id: "botToken", label: "Bot token", kind: "secret", hint: "xoxb" }] },
    },
    {
      id: "calendly",
      label: "Calendly",
      hint: "booking",
      group: "software",
      docsUrl: "https://example.com/calendly",
      credentialHint: "token",
      docMarkers: ["personal access token"],
      auth: { type: "fields", fields: [{ id: "personalAccessToken", label: "Token", kind: "secret", hint: "token" }] },
    },
  ],
  services: [
    {
      id: "rag",
      label: "Answer from your own records",
      hint: "RAG",
      needs: [{ label: "a database or a doc source", anyOf: ["postgres"] }],
    },
    {
      id: "agentic-frontdesk",
      label: "Front desk agent",
      hint: "agents",
      needs: [
        { label: "a calendar or booking tool", anyOf: ["google-calendar", "calendly"] },
        { label: "a way to reach customers", anyOf: ["twilio", "gmail", "slack"] },
      ],
    },
    {
      id: "inbox-triage",
      label: "Inbox drafts",
      hint: "inbox",
      needs: [{ label: "an inbox", anyOf: ["gmail", "slack"] }],
    },
  ],
  bundles: [
    {
      id: "rag",
      label: "Answer from your records",
      useCase: "RAG",
      hint: "questions from your data",
      serviceIds: ["rag"],
    },
    {
      id: "agents",
      label: "Front desk agents",
      useCase: "Agents",
      hint: "book and route",
      serviceIds: ["agentic-frontdesk"],
    },
    {
      id: "inbox",
      label: "Inbox help",
      useCase: "Inbox",
      hint: "draft replies",
      serviceIds: ["inbox-triage"],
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
        fields: { connectionString: parts("postgres", "://", "app", ":", "sec", "ret", "@", "localhost:5432/app") },
        formatOk: true,
      },
      { providerId: "twilio", status: "skipped", fields: {}, formatOk: null },
      { providerId: "google-calendar", status: "pending-oauth", fields: {}, formatOk: null },
    ],
    services: ["rag", "agentic-frontdesk"],
  };
}

test("dashboard marks RAG ready and agents waiting with plain gaps", () => {
  const views = assessDashboard(workspace(), catalog);
  const rag = views.find((view) => view.id === "rag");
  const agents = views.find((view) => view.id === "agents");
  const inbox = views.find((view) => view.id === "inbox");
  assert.equal(rag?.ready, true);
  assert.equal(rag?.mark, "+");
  assert.equal(agents?.ready, false);
  assert.equal(agents?.mark, "~");
  assert.match(agents?.headline ?? "", /Google Calendar still needs sign-in/);
  assert.match(agents?.headline ?? "", /Twilio is on the plan without a key/);
  assert.equal(inbox?.staged, false);
  assert.equal(inbox?.mark, "·");

  const text = renderDashboard(workspace(), catalog);
  assert.equal(text.includes("secret"), false);
  assert.match(text, /RAG\s+Answer from your records/);
  assert.match(text, /ready to stage/);
  assert.match(text, /not on this business's plan/);
});
