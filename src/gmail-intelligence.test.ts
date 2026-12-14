import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { loadCatalog } from "./catalog.js";
import { renderDashboardHtml } from "./dashboard-html.js";
import { GmailConnector, type GmailFetch } from "./gmail.js";
import { buildGmailReport, gmailViews, renderGmailReport, threadQuery, type GmailReport } from "./gmail-intelligence.js";
import { normalizeThread, type GmailMessage, type Mail } from "./gmail-message.js";
import { serveAndOpenHtml } from "./open.js";
import { loadWorkspace, saveGmailClient, saveWorkspace } from "./store.js";
import type { Workspace } from "./types.js";

const now = Date.parse("2026-12-14T16:00:00Z");
const hour = 3_600_000;
const self = "owner@example.com";
const contact = "Jo <jo@example.com>";
const incoming = (text: string, fields: Partial<Mail> = {}): Mail => ({
  at: now - hour, from: contact, to: self, sent: false, inbox: true, direct: true,
  subject: "December delivery", automated: false, text, ...fields,
});
const outgoing = (hours: number) => incoming("Can you confirm the new delivery date?", {
  at: now - hours * hour, sent: true, inbox: false, direct: false, from: self, to: contact,
});
const rows = (report: GmailReport, label: string) => report.groups.find((g) => g.label === label)!.items;
const encode = (text: string) => Buffer.from(text).toString("base64url");

test("triage tags individual inbox messages and shows one summary per thread, newest first", async () => {
  const report = await buildGmailReport("triage", [
    [incoming("Hi,\nCould you confirm the pickup?\nThanks!", { at: now - 3 * hour }), incoming("An extra detail.")],
    [incoming("The shop opens at 9.")],
    [incoming("Please pay invoice #42 by December 20.")],
    [incoming("You won! Claim your prize now. Can you confirm your address?")],
    [incoming("Can you call?", { at: now - 5 * hour }), outgoing(2)],
    [incoming("Please review the quote.", { at: now - 10 })],
    [incoming("Archived request?", { inbox: false })],
  ], now);
  assert.match(report.brief, /7 inbox messages · 6 threads/);
  assert.deepEqual(report.groups.map((group) => group.items.length), [2, 1, 2, 1]);
  const [newest, thread] = rows(report, "needs-reply");
  assert.equal(newest?.summary, "Please review the quote.");
  assert.equal(thread?.summary, "Could you confirm the pickup?");
  assert.deepEqual(thread?.tags?.map((tag) => tag.intent), ["needs-reply", "FYI"]);
  assert.match(renderGmailReport(report), /spam-candidate \(1\)/);
});

test("digest respects the exact 24 hour cutoff, groups by project or contact and extracts tasks and dates", async () => {
  const report = await buildGmailReport("digest", [
    [incoming("Please ignore the old task.", { at: now - 24 * hour - 1 }),
      incoming("Please send the proof by Friday at 3 PM. Confirm the color.", { at: now - 24 * hour, subject: "[Atlas] Artwork" })],
    [incoming("Payment due: 2026-12-19.", { subject: "Project Atlas: Invoice", from: "billing@example.com" })],
    [incoming("Can you check stock before tomorrow?")],
    [incoming("Closed for the holidays.", { from: "JO@example.com" })],
    [outgoing(1)],
    [incoming("Future message", { at: now + 1 })],
  ], now);
  assert.equal(threadQuery("digest", now), `after:${(now - 24 * hour) / 1000 - 1} -in:sent`);
  assert.equal(rows(report, "Project: Atlas").length, 2);
  assert.equal(rows(report, "jo@example.com").length, 2);
  assert.deepEqual(rows(report, "Project: Atlas").flatMap((item) => item.deadlines), ["2026-12-19", "Friday at 3 PM"]);
  assert.match(report.brief, /4 received · 2 groups · 3 action items/);
  assert.match(report.brief, /tomorrow/);
  assert.match(renderGmailReport(report), /Action: Confirm the color/);
  assert.doesNotMatch(JSON.stringify(report), /old task|Future message|new delivery date/);
});

test("radar separates quiet sent mail and unanswered requests; skips resolved, recent, automated and unrelated mail", async () => {
  const report = await buildGmailReport("radar", [
    [outgoing(48)], [outgoing(47)], [outgoing(31 * 24)],
    [outgoing(80), incoming("Please review by tomorrow.", { direct: false })],
    [incoming("Could you confirm?", { at: now - 6 * hour }), outgoing(2)],
    [incoming("Would you call?", { at: now - 8 * hour }), incoming("Never mind, all set.")],
    [incoming("Can you call us?", { direct: false })],
    [incoming("Did you forget something?", { automated: true })],
    [incoming("Claim your reward! Can you click here?")],
    [incoming("What time can I pick up?")],
  ], now);
  const waiting = rows(report, "Waiting on them");
  const answer = rows(report, "Needs your answer");
  assert.equal(waiting.length, 1);
  assert.match(waiting[0]!.draft!, /following up on “December delivery”/);
  assert.equal(answer.length, 2);
  assert.match(answer[0]!.draft!, /deadline of tomorrow/);
  assert.match(renderGmailReport(report), /Local draft:/);
});

test("MIME handling prefers plain text, strips quotes, ignores attachments, and detects sent aliases", () => {
  const base: GmailMessage = {
    id: "m", internalDate: String(now), labelIds: ["INBOX"],
    payload: {
      headers: [{ name: "From", value: contact }, { name: "To", value: `Owner <${self}>` }],
      parts: [
        { mimeType: "text/plain", filename: "receipt.txt", body: { data: encode("Invoice attached") } },
        { mimeType: "text/html", body: { data: encode("<b>Other</b>") } },
        { mimeType: "text/plain", body: { data: encode("Noted.\nOn Tuesday, Jo wrote:\n> Did you review?") } },
      ],
    },
  };
  const thread = normalizeThread([
    base, { ...base, internalDate: String(now - 10), labelIds: ["SENT"] },
    ...["SPAM", "TRASH", "DRAFT"].map((label) => ({ ...base, labelIds: [label] })),
    { ...base, payload: { mimeType: "text/html", body: { data: encode("<div>Done</div><blockquote>Reply?</blockquote>") } } },
    { ...base, payload: undefined, snippet: "Fallback" },
  ], self);
  assert.equal(thread[0]?.sent, true);
  assert.equal(thread[1]?.direct, true);
  assert.deepEqual(thread.map((mail) => mail.text), ["Noted.", "Noted.", "Done", "Fallback"]);
});

async function workspace(t: TestContext) {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-gmail-reports-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const clientId = "test.apps.googleusercontent.com";
  const plan: Workspace = {
    name: "Demo", version: 1, businessType: "retail", mode: "custom", catalogVersion: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), services: ["rag"],
    connectors: [{ providerId: "gmail", status: "ready", formatOk: true,
      fields: { email: self, clientId, refreshToken: randomUUID() } }],
  };
  await saveGmailClient(cwd, { client_id: clientId, client_secret: randomUUID() });
  await saveWorkspace(cwd, plan);
  return { cwd, plan };
}

test("all dashboard reports paginate read-only Gmail threads, deduplicate IDs, and never save results", async (t) => {
  const { cwd, plan } = await workspace(t);
  const calls: string[] = [];
  const http: GmailFetch = async (url, init) => {
    const target = new URL(url);
    calls.push(`${init.method} ${target.host}${target.pathname}`);
    if (target.host === "oauth2.googleapis.com") return Response.json({ access_token: randomUUID() });
    if (target.pathname.endsWith("/threads")) {
      return Response.json(target.searchParams.has("pageToken")
        ? { threads: [{ id: "a" }, { id: "b" }] } : { threads: [{ id: "a" }], nextPageToken: "more" });
    }
    return Response.json({ messages: [{
      id: "m", labelIds: ["INBOX"], internalDate: String(Date.now() - hour),
      payload: { mimeType: "text/plain", body: { data: encode("Please review the private shipment by Friday.") },
        headers: [{ name: "To", value: self }, { name: "From", value: contact }] },
    }] });
  };
  const gmail = new GmailConnector(cwd, async () => assert.fail("unexpected write"), http);
  const html = renderDashboardHtml(plan, loadCatalog());
  assert.doesNotMatch(html, /id="gmail"|data-gmail-view=|gmail-connect|Inbox help|Front desk agents/);
  const server = await serveAndOpenHtml(html, { openBrowser: false, gmail });
  t.after(server.close);
  for (const view of gmailViews) {
    const response = await fetch(`${server.url}api/gmail/${view}`, {
      method: "POST", headers: { origin: new URL(server.url).origin, "content-type": "application/json" }, body: "{}",
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const report = await response.json() as GmailReport;
    assert.equal(report.view, view);
    assert.equal(report.groups.flatMap((g) => g.items).length, 2);
    assert.match(renderGmailReport(report), /private shipment/);
    assert.equal(JSON.stringify(report).includes(plan.connectors[0]!.fields.refreshToken!), false);
  }
  assert.equal(calls.length, 13);
  assert.equal(calls.filter((call) => call.startsWith("POST oauth2.googleapis.com/token")).length, 1);
  for (const call of calls) {
    assert.match(call, /^(POST oauth2\.googleapis\.com\/token|GET gmail\.googleapis\.com\/gmail\/v1\/users\/me\/threads(?:\/[ab])?)$/);
  }
  assert.doesNotMatch(await (await fetch(server.url)).text(), /private shipment/);
  assert.deepEqual(await loadWorkspace(cwd), plan);
  assert.deepEqual((await readdir(path.join(cwd, ".tfai"))).sort(), ["gmail-client.json", "workspace.json"]);
});

test("back-to-back triage, digest, and radar reuse one access token and recover from Gmail 403 rate limits", async (t) => {
  const { cwd } = await workspace(t);
  let refreshes = 0;
  let threadGets = 0;
  const http: GmailFetch = async (url) => {
    const target = new URL(url);
    if (target.host === "oauth2.googleapis.com") {
      refreshes += 1;
      return Response.json({ access_token: `token-${refreshes}`, expires_in: 3600 });
    }
    if (target.pathname.endsWith("/threads")) {
      return Response.json({ threads: [{ id: "t1" }, { id: "t2" }] });
    }
    threadGets += 1;
    // First full thread fetch after the second report starts: simulate Google's common 403 quota shape.
    if (threadGets === 3) {
      return new Response(JSON.stringify({
        error: { errors: [{ reason: "userRateLimitExceeded" }], message: "User Rate Limit Exceeded" },
      }), { status: 403, headers: { "retry-after": "0", "content-type": "application/json" } });
    }
    return Response.json({ messages: [{
      id: `m${threadGets}`, labelIds: ["INBOX"], internalDate: String(Date.now() - hour),
      payload: { mimeType: "text/plain", body: { data: encode("Please review by Friday.") },
        headers: [{ name: "To", value: self }, { name: "From", value: contact }] },
    }] });
  };
  const gmail = new GmailConnector(cwd, async () => assert.fail("unexpected write"), http);
  for (const view of gmailViews) {
    const report = await gmail.report(view);
    assert.equal(report.view, view);
    assert.ok(report.groups.flatMap((group) => group.items).length >= 1);
  }
  assert.equal(refreshes, 1);
  assert.equal(threadGets, 7); // 6 successful thread bodies + 1 rate-limited retry
});

test("CLI runs all three reports against an empty mocked mailbox without network access", async (t) => {
  const { cwd } = await workspace(t);
  for (const [view, title] of [["triage", "Inbox triage"], ["digest", "Daily digest"], ["radar", "Follow-up radar"]]) {
    const script = `
      globalThis.fetch = async (url) => Response.json(url.endsWith("/token") ? {access_token: crypto.randomUUID()} : {});
      process.argv = ["node", "tfai", "gmail", "${view}"];
      await import(${JSON.stringify(new URL("./cli.ts", import.meta.url).href)});
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--import", import.meta.resolve("tsx"), "--input-type=module", "-e", script,
    ], { cwd });
    assert.ok(stdout.startsWith(title!));
    assert.match(stdout, /0 (?:inbox messages|received|follow-ups)/);
  }
});
