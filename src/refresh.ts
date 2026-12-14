import { UserError } from "./errors.js";
import { findProvider } from "./catalog.js";
import { containsSecretLike } from "./redact.js";
import { loadRefresh, saveRefresh } from "./store.js";
import type { Catalog, Provider, ProviderRefresh, RefreshReport } from "./types.js";

// Reads public provider documentation and records which credential names and
// auth markers are still documented. It never signs in and never stores secret values.

const USER_AGENT = "terraform4ai-catalog/0.1 (+public-docs-refresh)";
const ENV_NAME = /\b([A-Z][A-Z0-9_]{6,40})\b/g;
const INTERESTING = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|_SID|_URL|_DSN|_PWD)$/;
const ENV_STOP = new Set([
  "PRIMARY_KEY",
  "FOREIGN_KEY",
  "UNIQUE_KEY",
  "CANDIDATE_KEY",
  "SHORTCUT_KEY",
  "META_KEY",
]);

export type DocResponse = { status: number; html: string };
export type Fetcher = (url: string, signal: AbortSignal) => Promise<DocResponse>;

export function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#0*47;/g, "/")
    .replace(/&#0*58;/g, ":")
    .replace(/\s+/g, " ")
    .trim();
}

export function findEnvNames(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(new RegExp(ENV_NAME.source, "g"))) {
    const name = match[1];
    if (!name || !INTERESTING.test(name) || ENV_STOP.has(name) || containsSecretLike(name)) continue;
    found.add(name);
    if (found.size >= 8) break;
  }
  return [...found];
}

export function findSchemes(text: string): string[] {
  const found = new Set<string>();
  if (/postgres(?:ql)?:\/\//i.test(text)) found.add("postgres");
  if (/mysql:\/\//i.test(text)) found.add("mysql");
  if (/mongodb(?:\+srv)?:\/\//i.test(text)) found.add("mongodb");
  if (/\bfile:/i.test(text)) found.add("file");
  return [...found];
}

function pageTitle(html: string): string | null {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const raw = match?.[1];
  if (!raw) return null;
  const title = htmlToText(raw).slice(0, 140);
  if (!title || containsSecretLike(title)) return null;
  return title;
}

function isBotWall(html: string, title: string | null): boolean {
  const blob = `${title ?? ""}\n${html.slice(0, 4000)}`;
  return /just a moment|attention required|cf-browser-verification|cf-mitigated|enable javascript and cookies/i.test(
    blob,
  );
}

function withNames(note: string, envNames: readonly string[]): string {
  if (envNames.length === 0) return note;
  return `${note} Page names ${envNames.slice(0, 4).join(", ")}.`;
}

function scrub(result: ProviderRefresh): ProviderRefresh {
  const next: ProviderRefresh = {
    ...result,
    title: result.title && containsSecretLike(result.title) ? null : result.title,
    envNames: result.envNames.filter((name) => !containsSecretLike(name)),
    schemes: result.schemes.filter((name) => !containsSecretLike(name)),
    missingMarkers: result.missingMarkers.filter((name) => !containsSecretLike(name)),
    note: containsSecretLike(result.note)
      ? "Docs were read, but a scraped note looked like a secret and was dropped."
      : result.note,
  };
  if (containsSecretLike(JSON.stringify(next))) {
    return {
      ...next,
      title: null,
      envNames: [],
      schemes: [],
      missingMarkers: [],
      note: "Docs were read, but the result looked like it contained a secret and was reduced.",
    };
  }
  return next;
}

export function analyzeDocs(input: {
  providerId: string;
  url: string;
  httpStatus: number;
  html: string;
  markers: readonly string[];
  fetchedAt: string;
}): ProviderRefresh {
  const title = pageTitle(input.html);
  const base = {
    providerId: input.providerId,
    url: input.url,
    fetchedAt: input.fetchedAt,
    httpStatus: input.httpStatus,
    title,
    missingMarkers: [] as string[],
    envNames: [] as string[],
    schemes: [] as string[],
  };

  if (isBotWall(input.html, title)) {
    return scrub({
      ...base,
      status: "inconclusive",
      note: "Doc host presented a bot check. The saved hints were left unchanged.",
    });
  }

  if (input.httpStatus >= 400) {
    return scrub({
      ...base,
      status: "unreachable",
      note: `HTTP ${input.httpStatus}.`,
    });
  }

  const text = htmlToText(input.html);
  const missing = input.markers.filter((marker) => !text.toLowerCase().includes(marker.toLowerCase()));
  const envNames = findEnvNames(text);
  const schemes = findSchemes(text);

  if (text.length < 500 && missing.length === input.markers.length) {
    return scrub({
      ...base,
      status: "inconclusive",
      missingMarkers: [...missing],
      note: "Page returned too little text to check. It may render in the browser.",
    });
  }

  if (missing.length > 0) {
    return scrub({
      ...base,
      status: "drift",
      missingMarkers: [...missing],
      envNames,
      schemes,
      note: withNames(`Docs no longer mention ${missing.join(", ")}.`, envNames),
    });
  }

  return scrub({
    ...base,
    status: "confirmed",
    envNames,
    schemes,
    note: withNames(`Docs still mention ${input.markers.join(", ")}.`, envNames),
  });
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the docs host";
  }
}

function errorNote(url: string, err: unknown): string {
  const host = safeHost(url);
  const reason = err instanceof Error ? err.name : "Error";
  if (reason === "TimeoutError" || reason === "AbortError") return `Timed out reading ${host}.`;
  return `Could not read ${host} (${reason}).`;
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const room = maxBytes - total;
      if (value.byteLength > room) {
        chunks.push(value.subarray(0, room));
        total += room;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

async function fetchDocs(url: string, signal: AbortSignal): Promise<DocResponse> {
  const response = await fetch(url, {
    redirect: "follow",
    signal,
    headers: {
      "user-agent": USER_AGENT,
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    },
  });
  return { status: response.status, html: await readBody(response, 1_500_000) };
}

async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await fn(item);
    }
  }
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

function targetsFor(catalog: Catalog, providerId: string | undefined): Provider[] {
  if (!providerId) return [...catalog.providers];
  const provider = findProvider(catalog, providerId);
  if (!provider) {
    const ids = catalog.providers.map((entry) => entry.id).join(", ");
    throw new UserError(`Unknown tool "${providerId}". Known ids: ${ids}`);
  }
  return [provider];
}

function mergeResults(
  catalog: Catalog,
  previous: RefreshReport | null,
  fresh: readonly ProviderRefresh[],
  refreshedAt: string,
): RefreshReport {
  const byId = new Map((previous?.results ?? []).map((result) => [result.providerId, result]));
  for (const result of fresh) byId.set(result.providerId, result);
  const results: ProviderRefresh[] = [];
  for (const provider of catalog.providers) {
    const result = byId.get(provider.id);
    if (result) results.push(result);
  }
  return { version: 1, refreshedAt, results };
}

export async function refreshCatalog(options: {
  catalog: Catalog;
  cwd: string;
  providerId?: string;
  fetcher?: Fetcher;
  now?: () => Date;
  onProgress?: (done: number, total: number, label: string) => void;
}): Promise<{ report: RefreshReport; fetched: ProviderRefresh[] }> {
  const targets = targetsFor(options.catalog, options.providerId);
  const fetchedAt = (options.now ?? (() => new Date()))().toISOString();
  const fetcher = options.fetcher ?? fetchDocs;
  let done = 0;
  const fetched = await mapPool(targets, 4, async (provider) => {
    let result: ProviderRefresh;
    try {
      const response = await fetcher(provider.docsUrl, AbortSignal.timeout(12_000));
      result = analyzeDocs({
        providerId: provider.id,
        url: provider.docsUrl,
        httpStatus: response.status,
        html: response.html,
        markers: provider.docMarkers,
        fetchedAt,
      });
    } catch (err) {
      result = scrub({
        providerId: provider.id,
        url: provider.docsUrl,
        fetchedAt,
        status: "unreachable",
        httpStatus: null,
        title: null,
        missingMarkers: [],
        envNames: [],
        schemes: [],
        note: errorNote(provider.docsUrl, err),
      });
    }
    done += 1;
    options.onProgress?.(done, targets.length, provider.label);
    return result;
  });
  const previous = await loadRefresh(options.cwd);
  const report = mergeResults(options.catalog, previous, fetched, fetchedAt);
  await saveRefresh(options.cwd, report);
  return { report, fetched };
}
