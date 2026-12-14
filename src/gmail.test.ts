import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { connectAutomationProvider } from "./automation.js";
import { loadCatalog } from "./catalog.js";
import { runTests } from "./check.js";
import { renderDashboardHtml } from "./dashboard-html.js";
import { GmailConnector, readGmailClient } from "./gmail.js";
import { importGmailClient, signInGmail } from "./gmail-wizard.js";
import { serveAndOpenHtml } from "./open.js";
import { renderPlan } from "./plan.js";
import { loadWorkspace, saveDashboardHtml, saveGmailClient, saveWorkspace, workspacePath } from "./store.js";
import type { Workspace } from "./types.js";

const catalog = loadCatalog();
const scope = "https://www.googleapis.com/auth/gmail.readonly";
const client = { client_id: "example.apps.googleusercontent.com", client_secret: randomUUID() };

async function setup(t: TestContext) {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-gmail-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const workspace: Workspace = {
    version: 1, name: "Demo", businessType: "retail", mode: "quick", catalogVersion: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    connectors: [{ providerId: "gmail", status: "pending-oauth", formatOk: null, fields: {} }],
    services: ["rag"],
  };
  await saveWorkspace(cwd, workspace);
  const clientFile = path.join(cwd, ".tfai", "gmail-client.json");
  return { cwd, workspace, clientFile };
}

test("wizard signs in before a workspace exists and stores only the validated client on save", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "tfai-onboard-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(path.join(cwd, "Desktop Client.json"), JSON.stringify({
    installed: { ...client, extra: "not needed" },
  }));
  const imported = await importGmailClient(cwd, "'Desktop Client.json'");
  assert.deepEqual(imported, client);
  assert.deepEqual(await importGmailClient(cwd, "Desktop\\ Client.json"), client);
  const refresh = randomUUID();
  const code = randomUUID();
  let callbackPage: Promise<string> | undefined;
  const connector = await signInGmail(imported, async (local) => {
    const start = await fetch(local, { redirect: "manual" });
    assert.equal(start.status, 302);
    const auth = new URL(start.headers.get("location")!);
    assert.equal(auth.origin, "https://accounts.google.com");
    assert.equal(auth.searchParams.get("scope"), scope);
    const redirect = auth.searchParams.get("redirect_uri")!;
    assert.equal(new URL(redirect).origin, new URL(local).origin);
    const mismatch = await fetch(`${redirect}?state=wrong`);
    assert.equal(mismatch.status, 400);
    const state = auth.searchParams.get("state")!;
    callbackPage = fetch(`${redirect}?${new URLSearchParams({ state, code })}`).then((res) => res.text());
  }, async (url, init) => {
    if (url.includes("/profile?")) return Response.json({ emailAddress: "demo@example.com" });
    const grant = init.body as URLSearchParams;
    if (grant.get("code") !== code || !grant.get("code_verifier")) return new Response(null, { status: 400 });
    return Response.json({ scope, refresh_token: refresh, access_token: randomUUID() });
  }, AbortSignal.timeout(5000));
  assert.equal(connector.status, "ready");
  assert.equal(connector.fields.refreshToken, refresh);
  const page = await callbackPage;
  assert.ok(page?.includes("Return to the ToolFuse wizard"));
  for (const value of [code, refresh, client.client_secret]) assert.equal(page.includes(value), false);
  await assert.rejects(stat(path.join(cwd, ".tfai")), { code: "ENOENT" });
  await saveGmailClient(cwd, imported);
  assert.deepEqual(await readGmailClient(cwd), client);
  assert.equal((await stat(path.join(cwd, ".tfai/gmail-client.json"))).mode & 0o777, 0o600);
});

test("wizard consent denial and timeout leave an existing plan and client unchanged", async (t) => {
  const { cwd, workspace } = await setup(t);
  await saveGmailClient(cwd, client);
  const replacement = { ...client, client_secret: randomUUID() };
  const http = async () => assert.fail("no token exchange expected");
  await assert.rejects(signInGmail(replacement, async (local) => {
    const start = await fetch(local, { redirect: "manual" });
    const params = new URL(start.headers.get("location")!).searchParams;
    await fetch(`${params.get("redirect_uri")}?state=${params.get("state")}&error=access_denied`);
  }, http, AbortSignal.timeout(5000)), /cancelled/);
  await assert.rejects(signInGmail(replacement, async () => {}, http, AbortSignal.abort()), /timed out/);
  assert.deepEqual(await loadWorkspace(cwd), workspace);
  assert.deepEqual(await readGmailClient(cwd), client);
});

test("local server connects Gmail, refreshes for read-only search and profile checks, then disconnects", async (t) => {
  const { cwd, workspace, clientFile } = await setup(t);
  await writeFile(clientFile, JSON.stringify({ installed: client }), { mode: 0o600 });
  const access = randomUUID();
  const refresh = randomUUID();
  const code = randomUUID();
  const email = "shop@example.com";
  const snippet = "Private order information";
  const query = "from:someone@example.com & subject:boots";
  const calls: URL[] = [];
  const grants: URLSearchParams[] = [];
  const http = async (url: string, init?: RequestInit) => {
    const target = new URL(url);
    calls.push(target);
    if (url === "https://oauth2.googleapis.com/token" && init?.method === "POST") {
      const grant = init.body as URLSearchParams;
      grants.push(grant);
      return Response.json({
        access_token: access, scope,
        ...(grant.has("code") ? { refresh_token: refresh } : {}),
      });
    }
    if (target.origin !== "https://gmail.googleapis.com" || init?.method !== "GET" ||
        new Headers(init.headers).get("Authorization") !== `Bearer ${access}`) return new Response(null, { status: 401 });
    if (target.pathname.endsWith("/profile")) return Response.json({ emailAddress: email });
    if (target.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "1" }] });
    return Response.json({
      snippet, payload: { headers: [{ name: "Subject", value: "<b>Order</b>" }, { name: "From", value: email }] },
      raw: "not requested",
    });
  };
  let html = renderDashboardHtml(workspace, catalog);
  const gmail = new GmailConnector(cwd, async (updated) => {
    html = renderDashboardHtml(updated, catalog);
    await saveDashboardHtml(cwd, html);
  }, http);
  const server = await serveAndOpenHtml(() => html, { openBrowser: false, gmail });
  t.after(server.close);
  const origin = new URL(server.url).origin;
  const post = (action: string, body = {}, from = origin) => fetch(`${origin}/api/gmail/${action}`, {
    method: "POST", headers: { origin: from, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.doesNotMatch(html, /id="gmail"|id="gmail-connect"|id="gmail-search"|data-gmail-view=/);
  assert.equal((await post("connect", {}, "https://example.com")).status, 403);
  const start = await post("connect");
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const auth = new URL((await start.json()).url);
  assert.equal(auth.origin, "https://accounts.google.com");
  const params = auth.searchParams;
  assert.equal(params.get("scope"), scope);
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("access_type"), "offline");
  assert.equal(params.get("redirect_uri"), `${origin}/oauth/gmail/callback`);
  assert.equal(auth.href.includes(client.client_secret), false);
  const callback = (state: string, browser = cookie) =>
    fetch(`${params.get("redirect_uri")}?${new URLSearchParams({ state, code })}`, {
      redirect: "manual", headers: { cookie: browser },
    });
  const state = params.get("state")!;
  assert.match((await callback("incorrect")).headers.get("location")!, /failed/);
  assert.match((await callback(state, "")).headers.get("location")!, /failed/);
  assert.equal(calls.length, 0);
  const returned = await callback(state);
  assert.equal(returned.status, 303);
  assert.equal(returned.headers.get("location"), "/?gmail=connected#gmail");
  assert.match((await callback(state)).headers.get("location")!, /failed/);
  assert.equal(grants.length, 1);
  const grant = grants[0]!;
  assert.equal(grant.get("code"), code);
  assert.equal(grant.get("redirect_uri"), params.get("redirect_uri"));
  assert.equal(createHash("sha256").update(grant.get("code_verifier")!).digest("base64url"), params.get("code_challenge"));
  assert.equal((await stat(workspacePath(cwd))).mode & 0o777, 0o600);
  const saved = (await loadWorkspace(cwd))!;
  assert.equal(saved.connectors[0]?.fields.refreshToken, refresh);
  assert.equal(saved.connectors[0]?.status, "ready");
  assert.equal(JSON.stringify(saved).includes(access), false);
  assert.equal(JSON.stringify(saved).includes(client.client_secret), false);
  const page = await (await fetch(server.url)).text();
  assert.doesNotMatch(page, /id="gmail-search"|id="gmail-connect"/);
  const report = await runTests(saved, catalog, { cwd, fetch: http });
  assert.equal(report.connectors[0]?.outcome, "pass");
  assert.equal(calls.some((call) => call.pathname.includes("/messages")), false);
  const palette = await connectAutomationProvider(cwd, catalog, { providerId: "gmail" });
  assert.equal(palette.state, "lit");
  assert.equal((await post("search", { query: " " })).status, 400);
  const search = await post("search", { query });
  assert.deepEqual(await search.json(), {
    email, messages: [{ subject: "<b>Order</b>", from: email, date: "", snippet }],
  });
  assert.equal(grants[2]?.get("refresh_token"), refresh);
  assert.equal(calls.at(-2)?.searchParams.get("q"), query);
  assert.equal(calls.at(-2)?.searchParams.get("maxResults"), "5");
  assert.equal(calls.at(-1)?.searchParams.get("format"), "metadata");
  const snapshot = await readFile(path.join(cwd, ".tfai/dashboard.html"), "utf8");
  const publicData = JSON.stringify([page, snapshot, palette, report, renderPlan(saved, catalog, null)]);
  for (const value of [client.client_secret, code, access, refresh, snippet, email]) {
    assert.equal(publicData.includes(value), false);
  }
  assert.equal((await post("disconnect")).status, 200);
  assert.equal((await readFile(workspacePath(cwd), "utf8")).includes(refresh), false);
  assert.equal((await post("search", { query })).status, 400);
});

test("missing or wrong client, denied consent, and excessive scopes leave the plan unchanged", async (t) => {
  const { cwd, workspace, clientFile } = await setup(t);
  const redirect = "http://127.0.0.1:8888/oauth/gmail/callback";
  const gmail = new GmailConnector(cwd, async () => assert.fail("unexpected update"), async () =>
    Response.json({ scope: "https://mail.google.com/", access_token: randomUUID(), refresh_token: randomUUID() }));
  await assert.rejects(gmail.begin(redirect), /gmail-client.json/);
  await writeFile(clientFile, JSON.stringify({ web: client }));
  await assert.rejects(gmail.begin(redirect), /Desktop app/);
  await writeFile(clientFile, JSON.stringify({ installed: client }));
  const { state } = await gmail.begin(redirect);
  await assert.rejects(gmail.complete(new URLSearchParams({ state, error: "access_denied" }), state), /cancelled/);
  const next = await gmail.begin(redirect);
  const params = new URLSearchParams({ state: next.state, code: randomUUID() });
  await assert.rejects(gmail.complete(params, next.state), /read-only/);
  assert.deepEqual(await loadWorkspace(cwd), workspace);
});

test("an expired Google grant prompts reconnection without exposing the provider response", async (t) => {
  const { cwd, workspace, clientFile } = await setup(t);
  await writeFile(clientFile, JSON.stringify({ installed: client }));
  const refreshToken = randomUUID();
  workspace.connectors = [{
    providerId: "gmail", status: "ready", formatOk: true, fields: { clientId: client.client_id, refreshToken },
  }];
  await saveWorkspace(cwd, workspace);
  const refused = async () => Response.json({ error: "invalid_grant", error_description: refreshToken }, { status: 400 });
  const report = await runTests(workspace, catalog, { cwd, fetch: refused });
  assert.equal(report.connectors[0]?.outcome, "fail");
  assert.match(report.connectors[0]?.detail ?? "", /Reconnect Gmail/);
  assert.equal(JSON.stringify(report).includes(refreshToken), false);
  const gmail = new GmailConnector(cwd, async () => assert.fail("unexpected update"), refused);
  await assert.rejects(gmail.search("in:inbox"), /Reconnect Gmail/);
});
