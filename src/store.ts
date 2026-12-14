import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { UserError } from "./errors.js";
import type { GmailClient } from "./gmail.js";
import { containsSecretLike } from "./redact.js";
import type {
  BusinessType,
  CheckOutcome,
  ConnectorState,
  ConnectorStatus,
  RampMode,
  RefreshReport,
  RefreshStatus,
  TestReport,
  Workspace,
} from "./types.js";

const BUSINESS_TYPES = new Set<BusinessType>([
  "local-service",
  "professional",
  "retail",
  "hospitality",
  "other",
]);
const MODES = new Set<RampMode>(["quick", "custom"]);
const CONNECTOR_STATUSES = new Set<ConnectorStatus>(["ready", "skipped", "pending-oauth"]);
const REFRESH_STATUSES = new Set<RefreshStatus>(["confirmed", "drift", "inconclusive", "unreachable"]);
const CHECK_OUTCOMES = new Set<CheckOutcome>(["pass", "fail", "skip", "pending"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

export function assertSafeCwd(cwd: string): void {
  if (path.resolve(cwd) === path.resolve(homedir())) {
    throw new UserError("Run tfai inside the business project folder, not your home directory.");
  }
}

export function workspacePath(cwd: string): string {
  return path.join(cwd, ".tfai", "workspace.json");
}

export function refreshPath(cwd: string): string {
  return path.join(cwd, ".tfai", "catalog-refresh.json");
}

export function testReportPath(cwd: string): string {
  return path.join(cwd, ".tfai", "test-report.json");
}

export function dashboardHtmlPath(cwd: string): string {
  return path.join(cwd, ".tfai", "dashboard.html");
}

/**
 * SQLite database path from the workspace plan (connector fields), if any.
 * Display/query helpers should call this instead of hardcoding a sample path.
 */
export function sqliteDatabasePath(workspace: Workspace): string | null {
  const connector = workspace.connectors.find((entry) => entry.providerId === "sqlite");
  if (!connector) return null;
  const filePath = connector.fields.filePath?.trim();
  return filePath ? filePath : null;
}

async function ensurePrivateDir(cwd: string): Promise<string> {
  assertSafeCwd(cwd);
  const dir = path.join(cwd, ".tfai");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return dir;
}

async function writeAtomic(file: string, contents: string, mode: number): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, contents, { encoding: "utf8", mode });
    await chmod(tmp, mode);
    await rename(tmp, file);
    await chmod(file, mode);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function stringRecord(value: unknown, ctx: string): Record<string, string> {
  if (!isRecord(value)) throw new UserError(`${ctx} is missing its fields.`);
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (typeof entry !== "string") throw new UserError(`${ctx} field ${key} is not text.`);
    out[key] = entry;
  }
  return out;
}

function parseConnector(value: unknown, index: number): ConnectorState {
  const ctx = `Connector ${index}`;
  if (!isRecord(value)) throw new UserError(`${ctx} is not an object.`);
  const providerId = value.providerId;
  const status = value.status;
  if (typeof providerId !== "string" || providerId.trim() === "") {
    throw new UserError(`${ctx} is missing a provider.`);
  }
  if (typeof status !== "string" || !CONNECTOR_STATUSES.has(status as ConnectorStatus)) {
    throw new UserError(`${ctx} has an unknown status.`);
  }
  const formatOk = value.formatOk;
  if (formatOk !== null && typeof formatOk !== "boolean") {
    throw new UserError(`${ctx} has a bad format flag.`);
  }
  return {
    providerId,
    status: status as ConnectorStatus,
    fields: stringRecord(value.fields ?? {}, ctx),
    formatOk: formatOk ?? null,
  };
}

function parseWorkspace(value: unknown): Workspace {
  if (!isRecord(value)) throw new UserError("Workspace file is not a JSON object.");
  if (value.version !== 1) throw new UserError("This workspace was written by a different version of tfai.");
  if (typeof value.name !== "string" || value.name.trim() === "") {
    throw new UserError("Workspace is missing a business name.");
  }
  if (typeof value.businessType !== "string" || !BUSINESS_TYPES.has(value.businessType as BusinessType)) {
    throw new UserError("Workspace has an unknown business type.");
  }
  if (typeof value.mode !== "string" || !MODES.has(value.mode as RampMode)) {
    throw new UserError("Workspace has an unknown mode.");
  }
  if (typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") {
    throw new UserError("Workspace is missing timestamps.");
  }
  if (typeof value.catalogVersion !== "number") {
    throw new UserError("Workspace is missing a catalog version.");
  }
  if (!Array.isArray(value.connectors) || !Array.isArray(value.services)) {
    throw new UserError("Workspace is missing connectors or services.");
  }
  const services = value.services.map((service, index) => {
    if (typeof service !== "string" || service.trim() === "") {
      throw new UserError(`Service ${index} is not a name.`);
    }
    return service;
  });
  return {
    version: 1,
    name: value.name,
    businessType: value.businessType as BusinessType,
    mode: value.mode as RampMode,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    catalogVersion: value.catalogVersion,
    connectors: value.connectors.map((connector, index) => parseConnector(connector, index)),
    services,
  };
}

export async function loadWorkspace(cwd: string): Promise<Workspace | null> {
  let raw: string;
  try {
    raw = await readFile(workspacePath(cwd), "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw err;
  }
  try {
    return parseWorkspace(JSON.parse(raw) as unknown);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError("Could not read .tfai/workspace.json. Move that file aside and run tfai again.");
  }
}

export async function saveWorkspace(cwd: string, workspace: Workspace): Promise<void> {
  const dir = await ensurePrivateDir(cwd);
  await writeAtomic(path.join(dir, "workspace.json"), `${JSON.stringify(workspace, null, 2)}\n`, 0o600);
}

export async function saveGmailClient(cwd: string, installed: GmailClient): Promise<void> {
  const dir = await ensurePrivateDir(cwd);
  await writeAtomic(path.join(dir, "gmail-client.json"), `${JSON.stringify({ installed }, null, 2)}\n`, 0o600);
}

function stringList(value: unknown, ctx: string): string[] {
  if (!Array.isArray(value)) throw new UserError(`${ctx} is not a list.`);
  return value.map((entry, index) => {
    if (typeof entry !== "string") throw new UserError(`${ctx}[${index}] is not text.`);
    return entry;
  });
}

function parseProviderRefresh(value: unknown, index: number): RefreshReport["results"][number] {
  const ctx = `Catalog result ${index}`;
  if (!isRecord(value)) throw new UserError(`${ctx} is not an object.`);
  const status = value.status;
  if (typeof status !== "string" || !REFRESH_STATUSES.has(status as RefreshStatus)) {
    throw new UserError(`${ctx} has an unknown status.`);
  }
  const httpStatus = value.httpStatus;
  if (httpStatus !== null && typeof httpStatus !== "number") {
    throw new UserError(`${ctx} has a bad HTTP status.`);
  }
  const title = value.title;
  if (title !== null && typeof title !== "string") throw new UserError(`${ctx} has a bad title.`);
  for (const key of ["providerId", "url", "fetchedAt", "note"] as const) {
    if (typeof value[key] !== "string" || value[key].trim() === "") {
      throw new UserError(`${ctx} is missing ${key}.`);
    }
  }
  return {
    providerId: value.providerId as string,
    url: value.url as string,
    fetchedAt: value.fetchedAt as string,
    status: status as RefreshStatus,
    httpStatus,
    title,
    missingMarkers: stringList(value.missingMarkers, `${ctx} missingMarkers`),
    envNames: stringList(value.envNames, `${ctx} envNames`),
    schemes: stringList(value.schemes, `${ctx} schemes`),
    note: value.note as string,
  };
}

export async function loadRefresh(cwd: string): Promise<RefreshReport | null> {
  let raw: string;
  try {
    raw = await readFile(refreshPath(cwd), "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw err;
  }
  if (containsSecretLike(raw)) {
    throw new UserError(
      "Refusing to read .tfai/catalog-refresh.json — it looks like it contains a secret. Delete that file and run tfai catalog refresh again.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new UserError("Could not read .tfai/catalog-refresh.json. Delete it and run tfai catalog refresh again.");
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.results)) {
    throw new UserError("Catalog report is from a different tfai version.");
  }
  if (typeof parsed.refreshedAt !== "string") throw new UserError("Catalog report is missing a date.");
  return {
    version: 1,
    refreshedAt: parsed.refreshedAt,
    results: parsed.results.map((entry, index) => parseProviderRefresh(entry, index)),
  };
}

export async function saveRefresh(cwd: string, report: RefreshReport): Promise<void> {
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (containsSecretLike(serialized)) {
    throw new UserError("Refused to save the catalog report — it looked like it contained a secret.");
  }
  const dir = await ensurePrivateDir(cwd);
  await writeAtomic(path.join(dir, "catalog-refresh.json"), serialized, 0o644);
}

function parseCheckRow(value: unknown, ctx: string): {
  outcome: CheckOutcome;
  summary: string;
  detail: string;
  checkedAt: string;
} {
  if (!isRecord(value)) throw new UserError(`${ctx} is not an object.`);
  const outcome = value.outcome;
  if (typeof outcome !== "string" || !CHECK_OUTCOMES.has(outcome as CheckOutcome)) {
    throw new UserError(`${ctx} has an unknown outcome.`);
  }
  for (const key of ["summary", "detail", "checkedAt"] as const) {
    if (typeof value[key] !== "string" || value[key].trim() === "") {
      throw new UserError(`${ctx} is missing ${key}.`);
    }
  }
  return {
    outcome: outcome as CheckOutcome,
    summary: value.summary as string,
    detail: value.detail as string,
    checkedAt: value.checkedAt as string,
  };
}

export async function saveDashboardHtml(cwd: string, html: string): Promise<string> {
  if (containsSecretLike(html)) {
    throw new UserError("Refused to save the dashboard — it looked like it contained a secret.");
  }
  const dir = await ensurePrivateDir(cwd);
  const file = path.join(dir, "dashboard.html");
  await writeAtomic(file, html, 0o644);
  return file;
}

export async function saveTestReport(cwd: string, report: TestReport): Promise<void> {
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (containsSecretLike(serialized)) {
    throw new UserError("Refused to save the test report — it looked like it contained a secret.");
  }
  const dir = await ensurePrivateDir(cwd);
  await writeAtomic(path.join(dir, "test-report.json"), serialized, 0o644);
}

export async function loadTestReport(cwd: string): Promise<TestReport | null> {
  let raw: string;
  try {
    raw = await readFile(testReportPath(cwd), "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw err;
  }
  if (containsSecretLike(raw)) {
    throw new UserError(
      "Refusing to read .tfai/test-report.json — it looks like it contains a secret. Delete that file and run tfai test again.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new UserError("Could not read .tfai/test-report.json. Delete it and run tfai test again.");
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.connectors) || !Array.isArray(parsed.services)) {
    throw new UserError("Test report is from a different tfai version.");
  }
  if (typeof parsed.businessName !== "string" || typeof parsed.testedAt !== "string") {
    throw new UserError("Test report is missing its header.");
  }
  for (const key of ["passed", "failed", "skipped", "pending"] as const) {
    if (typeof parsed[key] !== "number") throw new UserError(`Test report is missing ${key}.`);
  }
  return {
    version: 1,
    businessName: parsed.businessName,
    testedAt: parsed.testedAt,
    connectors: parsed.connectors.map((row, index) => {
      if (!isRecord(row) || typeof row.providerId !== "string" || typeof row.label !== "string") {
        throw new UserError(`Test connector ${index} is incomplete.`);
      }
      return { providerId: row.providerId, label: row.label, ...parseCheckRow(row, `Test connector ${index}`) };
    }),
    services: parsed.services.map((row, index) => {
      if (!isRecord(row) || typeof row.serviceId !== "string" || typeof row.label !== "string") {
        throw new UserError(`Test service ${index} is incomplete.`);
      }
      return { serviceId: row.serviceId, label: row.label, ...parseCheckRow(row, `Test service ${index}`) };
    }),
    passed: parsed.passed as number,
    failed: parsed.failed as number,
    skipped: parsed.skipped as number,
    pending: parsed.pending as number,
  };
}

function gitIgnoresWorkspace(cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("git", ["check-ignore", "-q", "--", ".tfai/workspace.json"], { cwd }, (err) => {
      resolve(!err);
    });
  });
}

function coversTfai(body: string): boolean {
  return body.split("\n").some((entry) => {
    const trimmed = entry.trim();
    return trimmed === ".tfai" || trimmed === ".tfai/" || trimmed === "/.tfai/";
  });
}

export function nextGitignore(body: string): string | null {
  if (coversTfai(body)) return null;
  if (body.length === 0) return ".tfai/\n";
  return body.endsWith("\n") ? `${body}.tfai/\n` : `${body}\n.tfai/\n`;
}

/** Adds .tfai/ to the project gitignore when git would otherwise see the workspace secrets. */
export async function ensureGitignore(cwd: string): Promise<boolean> {
  assertSafeCwd(cwd);
  if (await gitIgnoresWorkspace(cwd)) return false;
  const file = path.join(cwd, ".gitignore");
  let body = "";
  try {
    body = await readFile(file, "utf8");
  } catch (err) {
    if (!isEnoent(err)) throw err;
  }
  const next = nextGitignore(body);
  if (!next) return false;
  await writeFile(file, next, "utf8");
  return true;
}
