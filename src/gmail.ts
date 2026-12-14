import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { UserError } from "./errors.js";
import { buildGmailReport, threadQuery, type GmailView } from "./gmail-intelligence.js";
import { header, normalizeThread, type GmailMessage } from "./gmail-message.js";
import { loadWorkspace, saveWorkspace } from "./store.js";
import type { ConnectorState, Workspace } from "./types.js";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const GMAIL_CLIENT_FILE = ".tfai/gmail-client.json";
const RECONNECT = "Gmail needs a new Google sign-in. Choose Reconnect Gmail.";

export type GmailFetch = (url: string, init: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  text?(): Promise<string>;
}>;
export type GmailClient = { client_id: string; client_secret: string };

type CachedAccess = { token: string; expiresAt: number };

export async function readGmailClient(cwd: string, file = GMAIL_CLIENT_FILE): Promise<GmailClient> {
  let client;
  try {
    const json = JSON.parse(await readFile(path.resolve(cwd, file), "utf8"));
    client = json?.installed;
  } catch {
    throw new UserError(file === GMAIL_CLIENT_FILE
      ? `Save the Google Desktop app OAuth JSON as ${GMAIL_CLIENT_FILE}, then try again.`
      : "Could not read the OAuth JSON. Check the file path and try again.");
  }
  if (typeof client?.client_id !== "string" || !client.client_id.endsWith(".apps.googleusercontent.com") ||
      typeof client.client_secret !== "string" || !client.client_secret) {
    throw new UserError(`Use a Desktop app OAuth client from Google Cloud for ${GMAIL_CLIENT_FILE}.`);
  }
  // Never take authorization or token endpoints from a downloaded configuration.
  return { client_id: client.client_id, client_secret: client.client_secret };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasReadonlyScope(scope: string | undefined): boolean {
  if (scope === undefined) return true;
  return scope.split(/\s+/).includes(SCOPE);
}

function isRateLimited(status: number, body: string): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|Backend Error|concurrentLimit/i.test(body);
}

function retryAfterMs(response: { headers?: { get(name: string): string | null } }, attempt: number): number {
  const raw = response.headers?.get("retry-after");
  const seconds = raw ? Number(raw) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  return Math.min(250 * 2 ** attempt, 8_000);
}

async function request<T>(http: GmailFetch, url: string, init: RequestInit, attempts = 4): Promise<T> {
  let lastBusy = false;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await http(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (response.ok) return await response.json() as T;
      const body = typeof response.text === "function" ? await response.text().catch(() => "") : "";
      if (response.status === 401 || (url === TOKEN_URL && response.status === 400)) {
        throw new UserError(RECONNECT);
      }
      if (isRateLimited(response.status, body)) {
        lastBusy = true;
        if (attempt + 1 < attempts) {
          await sleep(retryAfterMs(response, attempt));
          continue;
        }
        throw new UserError("Gmail is busy. Try again in a minute.");
      }
      if (response.status === 403) {
        throw new UserError("Check that Gmail API is enabled and read-only access is allowed.");
      }
      if (response.status === 400) throw new UserError("Google refused the request. Check your Gmail search.");
    } catch (error) {
      if (error instanceof UserError) throw error;
    }
  }
  throw new UserError(lastBusy ? "Gmail is busy. Try again in a minute." : "Could not reach Gmail. Try again later.");
}

async function token(http: GmailFetch, client: GmailClient, grant: Record<string, string>) {
  const result = await request<{
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    expires_in?: number;
  }>(
    http, TOKEN_URL,
    { method: "POST", body: new URLSearchParams({ ...client, ...grant }) },
  );
  if (typeof result.access_token !== "string" || !result.access_token || !hasReadonlyScope(result.scope)) {
    throw new UserError("Google did not grant the requested read-only Gmail access.");
  }
  const expiresIn = typeof result.expires_in === "number" && result.expires_in > 0 ? result.expires_in : 3600;
  return {
    access: result.access_token,
    refresh: result.refresh_token,
    // Refresh a minute early so back-to-back scans do not race expiry.
    expiresAt: Date.now() + Math.max(60, expiresIn - 60) * 1000,
  };
}

function gmailGet<T>(http: GmailFetch, access: string, resource: string) {
  return request<T>(http, API + resource, { method: "GET", headers: { Authorization: `Bearer ${access}` } });
}

async function profile(http: GmailFetch, access: string) {
  const result = await gmailGet<{ emailAddress?: string }>(http, access, "/profile?fields=emailAddress");
  if (typeof result.emailAddress !== "string" || !result.emailAddress) {
    throw new UserError("Google did not return a Gmail profile.");
  }
  return result.emailAddress;
}

async function refreshAccess(cwd: string, fields: ConnectorState["fields"], http: GmailFetch): Promise<CachedAccess> {
  const client = await readGmailClient(cwd);
  if (client.client_id !== fields.clientId || !fields.refreshToken) throw new UserError(RECONNECT);
  const result = await token(http, client, { grant_type: "refresh_token", refresh_token: fields.refreshToken });
  return { token: result.access, expiresAt: result.expiresAt };
}

export async function checkGmail(cwd: string, fields: ConnectorState["fields"], http: GmailFetch = fetch) {
  await profile(http, (await refreshAccess(cwd, fields, http)).token);
}

/** A one-use OAuth exchange. The caller decides when to persist the returned connector. */
export class GmailSignIn {
  readonly state = randomBytes(32).toString("base64url");
  readonly url: string;
  private readonly verifier = randomBytes(48).toString("base64url");
  private readonly expires = Date.now() + 600_000;
  private used = false;

  constructor(
    private readonly client: GmailClient,
    private readonly redirect: string,
    private readonly http: GmailFetch = fetch,
  ) {
    const params = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirect,
      response_type: "code",
      scope: SCOPE,
      access_type: "offline",
      prompt: "consent",
      state: this.state,
      code_challenge: createHash("sha256").update(this.verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    this.url = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  }

  async complete(params: URLSearchParams): Promise<ConnectorState> {
    if (this.used || params.get("state") !== this.state || Date.now() >= this.expires) {
      throw new UserError("Gmail sign-in expired. Try again.");
    }
    this.used = true;
    const code = params.get("code");
    if (!code || params.has("error")) throw new UserError("Gmail sign-in cancelled.");
    const grant = await token(this.http, this.client, {
      grant_type: "authorization_code", code, code_verifier: this.verifier, redirect_uri: this.redirect,
    });
    if (typeof grant.refresh !== "string" || !grant.refresh) {
      throw new UserError("Please reconnect and allow offline access.");
    }
    const email = await profile(this.http, grant.access);
    return {
      providerId: "gmail", status: "ready", formatOk: true,
      fields: { clientId: this.client.client_id, refreshToken: grant.refresh, email },
    };
  }
}

export class GmailConnector {
  private pending?: GmailSignIn;
  private cached?: CachedAccess;
  private refreshing?: Promise<string>;

  constructor(
    private readonly cwd: string,
    private readonly changed?: (workspace: Workspace) => Promise<void>,
    private readonly http: GmailFetch = fetch,
  ) {}

  async begin(redirect: string) {
    const flow = new GmailSignIn(await readGmailClient(this.cwd), redirect, this.http);
    this.pending = flow;
    return { state: flow.state, url: flow.url };
  }

  async complete(params: URLSearchParams, browserState: string | undefined) {
    const flow = this.pending;
    if (!flow || flow.state !== browserState || params.get("state") !== flow.state) {
      throw new UserError("Gmail sign-in expired. Try again.");
    }
    this.pending = undefined;
    await this.save(await flow.complete(params));
  }

  private async save(connector: ConnectorState) {
    this.cached = undefined;
    this.refreshing = undefined;
    const workspace = await loadWorkspace(this.cwd);
    if (!workspace) throw new UserError("Run tfai to create a plan first.");
    workspace.connectors = workspace.connectors.filter((item) => item.providerId !== "gmail");
    workspace.connectors.push(connector);
    workspace.updatedAt = new Date().toISOString();
    await saveWorkspace(this.cwd, workspace);
    await this.changed?.(workspace);
  }

  async disconnect() {
    this.pending = undefined;
    await this.save({ providerId: "gmail", status: "pending-oauth", fields: {}, formatOk: null });
  }

  private async accessToken(fields: ConnectorState["fields"]): Promise<string> {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.token;
    if (this.refreshing) return this.refreshing;
    this.refreshing = refreshAccess(this.cwd, fields, this.http)
      .then((cached) => {
        this.cached = cached;
        return cached.token;
      })
      .finally(() => {
        this.refreshing = undefined;
      });
    return this.refreshing;
  }

  private async session() {
    const workspace = await loadWorkspace(this.cwd);
    const gmail = workspace?.connectors.find((item) => item.providerId === "gmail");
    if (gmail?.status !== "ready") throw new UserError("Connect Gmail first. Run tfai and select Gmail under Software.");
    const access = await this.accessToken(gmail.fields);
    return { access, email: gmail.fields.email || await profile(this.http, access) };
  }

  // Search previews stay lightweight. Reports need the whole thread, including sent replies.
  private async *threads(query: string) {
    const { access, email } = await this.session();
    const params = new URLSearchParams({ q: query, maxResults: "50", fields: "threads(id),nextPageToken" });
    const seen = new Set<string>();
    const pages = new Set<string>();
    while (true) {
      const page = await gmailGet<{ threads?: { id: string }[]; nextPageToken?: string }>(
        this.http, access, `/threads?${params}`,
      );
      const ids = (page.threads ?? []).map((thread) => thread.id).filter((id) => {
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      for (let offset = 0; offset < ids.length; offset += 2) {
        const batch = await Promise.all(ids.slice(offset, offset + 2).map(async (id) => {
          const thread = await gmailGet<{ messages?: GmailMessage[] }>(
            this.http, access, `/threads/${encodeURIComponent(id)}?format=full&fields=messages(id,internalDate,labelIds,snippet,payload)`,
          );
          return normalizeThread(thread.messages ?? [], email);
        }));
        yield* batch;
      }
      if (!page.nextPageToken) break;
      if (pages.has(page.nextPageToken)) throw new UserError("Gmail repeated a page. Please retry the scan.");
      pages.add(page.nextPageToken);
      params.set("pageToken", page.nextPageToken);
    }
  }

  report(view: GmailView, now = Date.now()) {
    return buildGmailReport(view, this.threads(threadQuery(view, now)), now);
  }

  async search(query: string) {
    if (!query.trim() || query.length > 500) throw new UserError("Enter a Gmail search of up to 500 characters.");
    const { access, email } = await this.session();
    const params = new URLSearchParams({ q: query.trim(), maxResults: "5", fields: "messages(id)" });
    const list = await gmailGet<{ messages?: { id: string }[] }>(this.http, access, `/messages?${params}`);
    const messages = await Promise.all((list.messages ?? []).slice(0, 5).map(async ({ id }) => {
      const message = await gmailGet<GmailMessage>(this.http, access,
        `/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date&fields=snippet,payload(headers)`);
      return {
        subject: header(message.payload, "subject") || "(No subject)", from: header(message.payload, "from"),
        date: header(message.payload, "date"), snippet: message.snippet ?? "",
      };
    }));
    return { email, messages };
  }
}
