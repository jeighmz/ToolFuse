import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { findProvider } from "./catalog.js";
import { UserError } from "./errors.js";
import { containsSecretLike } from "./redact.js";
import { assertSafeCwd, loadWorkspace, saveWorkspace } from "./store.js";
import type { Catalog, ConnectorState, FieldSpec, Workspace } from "./types.js";

/** ISO currencies Stripe treats as zero-decimal. Totals stay in minor units. */
export const ZERO_DECIMAL_CURRENCIES = [
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
] as const;

export const PAYMENT_PROVIDERS = [
  { id: "stripe", label: "Stripe" },
  { id: "square", label: "Square" },
  { id: "shopify", label: "Shopify" },
] as const;

export type PaymentProviderId = (typeof PAYMENT_PROVIDERS)[number]["id"];

export type PaymentStatus = "succeeded" | "pending" | "failed" | "refunded";

export type PaymentRecord = {
  id: string;
  createdAt: string;
  amountMinor: number;
  refundedMinor: number;
  currency: string;
  status: PaymentStatus;
  description: string;
};

export type PaymentSnapshot = {
  version: 1;
  signedOut: boolean;
  providerId: PaymentProviderId | null;
  accountLabel: string | null;
  pulledAt: string | null;
  payments: PaymentRecord[];
};

export type PaymentSessionPublic = {
  loggedIn: boolean;
  providerId: PaymentProviderId | null;
  label: string | null;
  accountLabel: string | null;
  pulledAt: string | null;
};

export type PaymentDay = {
  date: string;
  amountMinor: number;
};

export type PaymentAnalytics = {
  providerId: PaymentProviderId;
  providerLabel: string;
  accountLabel: string;
  pulledAt: string;
  currency: string;
  currencyExponent: number;
  grossMinor: number;
  refundedMinor: number;
  netMinor: number;
  averageMinor: number;
  count: number;
  succeeded: number;
  pending: number;
  failed: number;
  refundedCount: number;
  mixedCurrency: boolean;
  windowNote: string;
  days: PaymentDay[];
  recent: PaymentRecord[];
};

export type PaymentDashboardState = {
  session: PaymentSessionPublic;
  analytics: PaymentAnalytics | null;
  autopull: boolean;
};

export type PaymentFetch = (url: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

export type PaymentDeps = {
  fetch?: PaymentFetch;
  now?: () => Date;
};

const SQUARE_VERSION = "2024-10-17";
const SQUARE_HOSTS = ["https://connect.squareup.com", "https://connect.squareupsandbox.com"] as const;
const SHOPIFY_API = "2024-10";
const DAY_WINDOW = 14;
const PULL_LIMIT = 100;

const BUILTIN_FIELDS: Record<PaymentProviderId, FieldSpec[]> = {
  stripe: [
    {
      id: "secretKey",
      label: "Restricted API key",
      kind: "secret",
      hint: "Starts with rk_ or sk_.",
      pattern: "^(sk|rk)_(test|live)_[A-Za-z0-9]+$",
      patternHint: "rk_live_… or sk_test_…",
    },
  ],
  square: [
    {
      id: "accessToken",
      label: "Access token",
      kind: "secret",
      hint: "Production or sandbox access token from the Developer Console.",
    },
  ],
  shopify: [
    {
      id: "adminAccessToken",
      label: "Admin API access token",
      kind: "secret",
      hint: "Shown once when you install the custom app.",
      pattern: "^shp(at|ca|tk)_",
      patternHint: "shpat_…",
    },
    {
      id: "shopDomain",
      label: "Shop domain",
      kind: "text",
      hint: "The *.myshopify.com hostname, without https://.",
      pattern: "^[a-zA-Z0-9][a-zA-Z0-9-]*\\.myshopify\\.com$",
      patternHint: "northside.myshopify.com",
    },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

export function paymentsPath(cwd: string): string {
  return path.join(cwd, ".tfai", "payments.json");
}

export function isPaymentProviderId(value: string): value is PaymentProviderId {
  return PAYMENT_PROVIDERS.some((provider) => provider.id === value);
}

export function paymentProviderLabel(id: PaymentProviderId): string {
  return PAYMENT_PROVIDERS.find((provider) => provider.id === id)?.label ?? id;
}

const ZERO_DECIMAL = new Set<string>(ZERO_DECIMAL_CURRENCIES);

export function currencyExponent(currency: string): number {
  return ZERO_DECIMAL.has(currency.toLowerCase()) ? 0 : 2;
}

export function formatMoney(amountMinor: number, currency: string): string {
  const code = currency.trim().toLowerCase() || "usd";
  const exponent = currencyExponent(code);
  const major = amountMinor / 10 ** exponent;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code.toUpperCase() }).format(major);
  } catch {
    return `${major.toFixed(exponent)} ${code.toUpperCase()}`;
  }
}

function loggedOutSession(): PaymentSessionPublic {
  return { loggedIn: false, providerId: null, label: null, accountLabel: null, pulledAt: null };
}

function connectorReady(connector: ConnectorState | undefined, id: PaymentProviderId): boolean {
  if (!connector || connector.status !== "ready" || connector.providerId !== id) return false;
  if (id === "stripe") return Boolean(connector.fields.secretKey?.trim());
  if (id === "square") return Boolean(connector.fields.accessToken?.trim());
  return Boolean(connector.fields.adminAccessToken?.trim() && connector.fields.shopDomain?.trim());
}

function readyPaymentConnector(workspace: Workspace, preferred?: PaymentProviderId | null): ConnectorState | null {
  const order: PaymentProviderId[] = preferred
    ? [preferred, ...PAYMENT_PROVIDERS.map((provider) => provider.id).filter((id) => id !== preferred)]
    : PAYMENT_PROVIDERS.map((provider) => provider.id);
  for (const id of order) {
    const connector = workspace.connectors.find((entry) => entry.providerId === id);
    if (connectorReady(connector, id)) return connector ?? null;
  }
  return null;
}

export function paymentView(workspace: Workspace, snapshot: PaymentSnapshot | null): PaymentDashboardState {
  if (snapshot?.signedOut) {
    return { session: loggedOutSession(), analytics: null, autopull: false };
  }
  const connector = readyPaymentConnector(workspace, snapshot?.providerId ?? null);
  if (!connector || !isPaymentProviderId(connector.providerId)) {
    return { session: loggedOutSession(), analytics: null, autopull: false };
  }
  const providerId = connector.providerId;
  const label = paymentProviderLabel(providerId);
  if (
    snapshot &&
    !snapshot.signedOut &&
    snapshot.providerId === providerId &&
    snapshot.pulledAt &&
    snapshot.accountLabel
  ) {
    return {
      session: {
        loggedIn: true,
        providerId,
        label,
        accountLabel: snapshot.accountLabel,
        pulledAt: snapshot.pulledAt,
      },
      analytics: summarizePayments(snapshot),
      autopull: false,
    };
  }
  return {
    session: { loggedIn: true, providerId, label, accountLabel: null, pulledAt: null },
    analytics: null,
    autopull: true,
  };
}

function noun(providerId: PaymentProviderId): string {
  if (providerId === "stripe") return "charges";
  if (providerId === "square") return "payments";
  return "orders";
}

function dayKey(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function lastDays(endIso: string, count: number): string[] {
  const end = new Date(endIso);
  const endUtc = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const days: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    days.push(new Date(endUtc - i * 86_400_000).toISOString().slice(0, 10));
  }
  return days;
}

export function summarizePayments(snapshot: PaymentSnapshot): PaymentAnalytics {
  if (!snapshot.providerId || !snapshot.pulledAt || !snapshot.accountLabel) {
    throw new UserError("Pulled payments are missing an account. Pull again.");
  }
  const providerId = snapshot.providerId;
  const payments = snapshot.payments;
  const currencies = new Map<string, number>();
  for (const payment of payments) {
    if (payment.status === "failed" || payment.status === "pending") continue;
    const currency = payment.currency.toLowerCase();
    currencies.set(currency, (currencies.get(currency) ?? 0) + payment.amountMinor);
  }
  let currency = payments[0]?.currency.toLowerCase() ?? "usd";
  let best = -1;
  for (const [code, amount] of currencies) {
    if (amount > best) {
      currency = code;
      best = amount;
    }
  }
  const inCurrency = (payment: PaymentRecord) => payment.currency.toLowerCase() === currency;
  const captured = payments.filter(
    (payment) => inCurrency(payment) && (payment.status === "succeeded" || payment.status === "refunded"),
  );
  const grossMinor = captured.reduce((sum, payment) => sum + payment.amountMinor, 0);
  const refundedMinor = captured.reduce((sum, payment) => sum + payment.refundedMinor, 0);
  const netMinor = grossMinor - refundedMinor;
  const capturedCount = captured.length;
  const days = lastDays(snapshot.pulledAt, DAY_WINDOW).map((date) => ({
    date,
    amountMinor: captured
      .filter((payment) => dayKey(payment.createdAt) === date)
      .reduce((sum, payment) => sum + (payment.amountMinor - payment.refundedMinor), 0),
  }));
  const recent = [...payments].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 8);
  const cap = payments.length >= PULL_LIMIT ? " (newest 100)" : "";
  let windowNote = `${payments.length} ${noun(providerId)} from ${paymentProviderLabel(providerId)}${cap}.`;
  if (currencies.size > 1) {
    windowNote += " Totals use the currency with the most volume. Other currencies stay on each row.";
  }
  return {
    providerId,
    providerLabel: paymentProviderLabel(providerId),
    accountLabel: snapshot.accountLabel,
    pulledAt: snapshot.pulledAt,
    currency,
    currencyExponent: currencyExponent(currency),
    grossMinor,
    refundedMinor,
    netMinor,
    averageMinor: capturedCount > 0 ? Math.round(grossMinor / capturedCount) : 0,
    count: payments.length,
    succeeded: payments.filter((payment) => payment.status === "succeeded").length,
    pending: payments.filter((payment) => payment.status === "pending").length,
    failed: payments.filter((payment) => payment.status === "failed").length,
    refundedCount: payments.filter((payment) => payment.status === "refunded").length,
    mixedCurrency: currencies.size > 1,
    windowNote,
    days,
    recent,
  };
}

function cleanText(value: string, fallback: string): string {
  const trimmed = value.replace(/\s+/g, " ").trim().slice(0, 140);
  if (!trimmed || containsSecretLike(trimmed)) return fallback;
  return trimmed;
}

function asMinor(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Math.max(0, Math.round(Number(value)));
  }
  return null;
}

function decimalToMinor(value: unknown, currency: string): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric)) return null;
  return Math.max(0, Math.round(numeric * 10 ** currencyExponent(currency)));
}

function paymentId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const id = String(value).trim();
  if (!id || id.length > 80 || containsSecretLike(id)) return null;
  return id;
}

function normalizeRecord(record: PaymentRecord): PaymentRecord | null {
  const created = new Date(record.createdAt);
  if (Number.isNaN(created.getTime())) return null;
  const amountMinor = Math.max(0, Math.round(record.amountMinor));
  let refundedMinor = Math.min(amountMinor, Math.max(0, Math.round(record.refundedMinor)));
  let status = record.status;
  if (status === "failed" || status === "pending") {
    refundedMinor = 0;
  } else if (status === "refunded" || (amountMinor > 0 && refundedMinor >= amountMinor)) {
    status = "refunded";
    refundedMinor = amountMinor;
  }
  return {
    id: record.id,
    createdAt: created.toISOString(),
    amountMinor,
    refundedMinor,
    currency: record.currency.toLowerCase(),
    status,
    description: cleanText(record.description, "Payment"),
  };
}

function parseStripeCharge(value: unknown): PaymentRecord | null {
  if (!isRecord(value)) return null;
  const id = paymentId(value.id);
  const amountMinor = asMinor(value.amount);
  const created = asMinor(value.created);
  const currency = typeof value.currency === "string" ? value.currency : "";
  if (!id || amountMinor === null || created === null || !currency) return null;
  const refundedMinor = Math.min(amountMinor, asMinor(value.amount_refunded) ?? 0);
  const rawStatus = typeof value.status === "string" ? value.status : "";
  let status: PaymentStatus = "pending";
  if (rawStatus === "failed") status = "failed";
  else if (rawStatus === "succeeded") status = value.refunded === true || refundedMinor >= amountMinor ? "refunded" : "succeeded";
  else status = "pending";
  const description = typeof value.description === "string" ? value.description : "";
  return normalizeRecord({
    id,
    createdAt: new Date(created * 1000).toISOString(),
    amountMinor,
    refundedMinor,
    currency,
    status,
    description,
  });
}

function parseSquarePayment(value: unknown): PaymentRecord | null {
  if (!isRecord(value)) return null;
  const id = paymentId(value.id);
  const createdAt = typeof value.created_at === "string" ? value.created_at : "";
  const money = isRecord(value.amount_money) ? value.amount_money : null;
  const amountMinor = money ? asMinor(money.amount) : null;
  const currency = money && typeof money.currency === "string" ? money.currency : "";
  if (!id || !createdAt || amountMinor === null || !currency) return null;
  const refundedMoney = isRecord(value.refunded_money) ? value.refunded_money : null;
  const refundedMinor = Math.min(amountMinor, refundedMoney ? asMinor(refundedMoney.amount) ?? 0 : 0);
  const raw = typeof value.status === "string" ? value.status.toUpperCase() : "";
  let status: PaymentStatus = "pending";
  if (raw === "FAILED" || raw === "CANCELED" || raw === "CANCELLED") status = "failed";
  else if (raw === "COMPLETED") status = refundedMinor >= amountMinor && amountMinor > 0 ? "refunded" : "succeeded";
  const description = typeof value.note === "string" ? value.note : "";
  return normalizeRecord({ id, createdAt, amountMinor, refundedMinor, currency, status, description });
}

function parseShopifyOrder(value: unknown): PaymentRecord | null {
  if (!isRecord(value)) return null;
  const id = paymentId(value.id);
  const createdAt = typeof value.created_at === "string" ? value.created_at : "";
  const currency = typeof value.currency === "string" ? value.currency : "";
  if (!id || !createdAt || !currency) return null;
  const total = decimalToMinor(value.total_price, currency);
  if (total === null) return null;
  const current = decimalToMinor(value.current_total_price ?? value.total_price, currency) ?? total;
  const refundedMinor = Math.min(total, Math.max(0, total - current));
  const financial = typeof value.financial_status === "string" ? value.financial_status : "";
  let status: PaymentStatus = "pending";
  if (financial === "voided") status = "failed";
  else if (financial === "refunded") status = "refunded";
  else if (financial === "paid" || financial === "partially_paid" || financial === "partially_refunded") status = "succeeded";
  const name = typeof value.name === "string" ? value.name : "";
  return normalizeRecord({
    id,
    createdAt,
    amountMinor: financial === "refunded" ? total : total,
    refundedMinor: financial === "refunded" ? total : refundedMinor,
    currency,
    status,
    description: name,
  });
}

function stripeAccountLabel(body: unknown): string {
  if (!isRecord(body)) return "Stripe";
  const settings = isRecord(body.settings) ? body.settings : null;
  const dashboard = settings && isRecord(settings.dashboard) ? settings.dashboard : null;
  const display = dashboard && typeof dashboard.display_name === "string" ? dashboard.display_name : "";
  const profile = isRecord(body.business_profile) ? body.business_profile : null;
  const name = profile && typeof profile.name === "string" ? profile.name : "";
  return cleanText(display || name, "Stripe");
}

function squareAccountLabel(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.locations)) return "Square";
  const first = body.locations.find(isRecord);
  const name = first && typeof first.name === "string" ? first.name : "";
  return cleanText(name, "Square");
}

function shopifyAccountLabel(body: unknown): string {
  if (!isRecord(body) || !isRecord(body.shop)) return "Shopify";
  const name = typeof body.shop.name === "string" ? body.shop.name : "";
  return cleanText(name, "Shopify");
}

function http(deps: PaymentDeps): PaymentFetch {
  return deps.fetch ?? ((url, init) => globalThis.fetch(url, init));
}

async function getJson(
  fetchImpl: PaymentFetch,
  url: string,
  headers: Record<string, string>,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  let response: { ok: boolean; status: number; json: () => Promise<unknown> };
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new UserError("Could not reach the payment processor. Check the network and try again.");
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { ok: response.ok, status: response.status, body };
}

function refuse(provider: string, status: number): UserError {
  if (status === 401 || status === 403) {
    return new UserError(`${provider} refused this key. Check it in the provider dashboard and try again.`);
  }
  return new UserError(`Could not reach ${provider} (HTTP ${status}).`);
}

async function pullStripe(secretKey: string, deps: PaymentDeps): Promise<{ accountLabel: string; payments: PaymentRecord[] }> {
  const auth = Buffer.from(`${secretKey}:`).toString("base64");
  const headers = { authorization: `Basic ${auth}` };
  const fetchImpl = http(deps);
  const account = await getJson(fetchImpl, "https://api.stripe.com/v1/account", headers);
  if (!account.ok) throw refuse("Stripe", account.status);
  const charges = await getJson(fetchImpl, `https://api.stripe.com/v1/charges?limit=${PULL_LIMIT}`, headers);
  if (!charges.ok) throw refuse("Stripe", charges.status);
  const data = isRecord(charges.body) && Array.isArray(charges.body.data) ? charges.body.data : [];
  return {
    accountLabel: stripeAccountLabel(account.body),
    payments: data.map(parseStripeCharge).filter((row): row is PaymentRecord => row !== null).slice(0, PULL_LIMIT),
  };
}

async function pullSquare(token: string, deps: PaymentDeps): Promise<{ accountLabel: string; payments: PaymentRecord[] }> {
  const fetchImpl = http(deps);
  const headers = { authorization: `Bearer ${token}`, "Square-Version": SQUARE_VERSION };
  let hostUsed: string | null = null;
  let locationsBody: unknown = null;
  let lastStatus = 0;
  for (const host of SQUARE_HOSTS) {
    const locations = await getJson(fetchImpl, `${host}/v2/locations`, headers);
    lastStatus = locations.status;
    if (locations.ok) {
      hostUsed = host;
      locationsBody = locations.body;
      break;
    }
    if (locations.status !== 401 && locations.status !== 403) throw refuse("Square", locations.status);
  }
  if (!hostUsed) throw refuse("Square", lastStatus || 401);
  const payments = await getJson(fetchImpl, `${hostUsed}/v2/payments?limit=${PULL_LIMIT}`, headers);
  if (!payments.ok) throw refuse("Square", payments.status);
  const rows = isRecord(payments.body) && Array.isArray(payments.body.payments) ? payments.body.payments : [];
  return {
    accountLabel: squareAccountLabel(locationsBody),
    payments: rows.map(parseSquarePayment).filter((row): row is PaymentRecord => row !== null).slice(0, PULL_LIMIT),
  };
}

function shopifyOrigin(shop: string): string {
  const domain = shop.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) {
    throw new UserError("Shop domain should look like northside.myshopify.com.");
  }
  return `https://${domain}`;
}

async function pullShopify(
  token: string,
  shop: string,
  deps: PaymentDeps,
): Promise<{ accountLabel: string; payments: PaymentRecord[] }> {
  const origin = shopifyOrigin(shop);
  const headers = { "X-Shopify-Access-Token": token };
  const fetchImpl = http(deps);
  const shopInfo = await getJson(fetchImpl, `${origin}/admin/api/${SHOPIFY_API}/shop.json`, headers);
  if (!shopInfo.ok) throw refuse("Shopify", shopInfo.status);
  const orders = await getJson(
    fetchImpl,
    `${origin}/admin/api/${SHOPIFY_API}/orders.json?status=any&limit=${PULL_LIMIT}`,
    headers,
  );
  if (!orders.ok) throw refuse("Shopify", orders.status);
  const rows = isRecord(orders.body) && Array.isArray(orders.body.orders) ? orders.body.orders : [];
  return {
    accountLabel: shopifyAccountLabel(shopInfo.body),
    payments: rows.map(parseShopifyOrder).filter((row): row is PaymentRecord => row !== null).slice(0, PULL_LIMIT),
  };
}

async function pullFromConnector(
  connector: ConnectorState,
  deps: PaymentDeps,
): Promise<{ providerId: PaymentProviderId; accountLabel: string; payments: PaymentRecord[] }> {
  if (!isPaymentProviderId(connector.providerId)) {
    throw new UserError("Choose Stripe, Square, or Shopify.");
  }
  if (connector.providerId === "stripe") {
    const secretKey = connector.fields.secretKey?.trim() ?? "";
    if (!secretKey || /[\r\n]/.test(secretKey)) throw new UserError("No Stripe key is on file.");
    const pulled = await pullStripe(secretKey, deps);
    return { providerId: "stripe", ...pulled };
  }
  if (connector.providerId === "square") {
    const token = connector.fields.accessToken?.trim() ?? "";
    if (!token || /[\s]/.test(token)) throw new UserError("No Square access token is on file.");
    const pulled = await pullSquare(token, deps);
    return { providerId: "square", ...pulled };
  }
  const token = connector.fields.adminAccessToken?.trim() ?? "";
  const shop = connector.fields.shopDomain?.trim() ?? "";
  if (!token || !shop || /[\s]/.test(token)) throw new UserError("Shopify needs a shop domain and an admin access token.");
  const pulled = await pullShopify(token, shop, deps);
  return { providerId: "shopify", ...pulled };
}

function fieldSpecs(catalog: Catalog, providerId: PaymentProviderId): FieldSpec[] {
  const provider = findProvider(catalog, providerId);
  if (provider?.auth.type === "fields") return provider.auth.fields;
  return BUILTIN_FIELDS[providerId];
}

function fieldsFromLogin(catalog: Catalog, body: unknown): { providerId: PaymentProviderId; fields: Record<string, string>; formatOk: boolean | null } {
  const record = isRecord(body) ? body : {};
  const providerId = typeof record.providerId === "string" ? record.providerId : "";
  if (!isPaymentProviderId(providerId)) throw new UserError("Choose Stripe, Square, or Shopify.");
  const fields: Record<string, string> = {};
  let sawPattern = false;
  let formatOk: boolean | null = null;
  for (const field of fieldSpecs(catalog, providerId)) {
    const raw = record[field.id];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) throw new UserError(`Enter ${field.label}.`);
    if (value.length > 4096) throw new UserError(`${field.label} is too long.`);
    if (field.kind === "secret" && /\s/.test(value)) throw new UserError(`${field.label} should be a single token.`);
    if (field.kind === "text" && (value.includes("\n") || value.startsWith("{"))) {
      throw new UserError(`Enter ${field.label} on one line.`);
    }
    if (field.pattern) {
      sawPattern = true;
      if (!new RegExp(field.pattern).test(value)) {
        const shape = field.patternHint ? ` Usual shape: ${field.patternHint}.` : "";
        throw new UserError(`${field.label} does not match the usual shape.${shape}`);
      }
    }
    fields[field.id] = field.id === "shopDomain" ? value.toLowerCase() : value;
  }
  if (sawPattern) formatOk = true;
  return { providerId, fields, formatOk };
}

async function requireWorkspace(cwd: string): Promise<Workspace> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  return workspace;
}

async function writeAtomic(file: string, contents: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, contents, { encoding: "utf8", mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, file);
    await chmod(file, 0o600);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function parsePayment(value: unknown): PaymentRecord | null {
  if (!isRecord(value)) return null;
  const id = paymentId(value.id);
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
  const currency = typeof value.currency === "string" ? value.currency : "";
  const amountMinor = asMinor(value.amountMinor);
  const refundedMinor = asMinor(value.refundedMinor) ?? 0;
  const status = value.status;
  const description = typeof value.description === "string" ? value.description : "";
  if (!id || !createdAt || !currency || amountMinor === null) return null;
  if (status !== "succeeded" && status !== "pending" && status !== "failed" && status !== "refunded") return null;
  return normalizeRecord({ id, createdAt, amountMinor, refundedMinor, currency, status, description });
}

function parseSnapshot(value: unknown): PaymentSnapshot {
  if (!isRecord(value) || value.version !== 1 || typeof value.signedOut !== "boolean") {
    throw new UserError("Could not read .tfai/payments.json. Move that file aside and pull payments again.");
  }
  const providerId = value.providerId;
  if (providerId !== null && (typeof providerId !== "string" || !isPaymentProviderId(providerId))) {
    throw new UserError("Could not read .tfai/payments.json. Move that file aside and pull payments again.");
  }
  const accountLabel = value.accountLabel;
  const pulledAt = value.pulledAt;
  if (accountLabel !== null && typeof accountLabel !== "string") {
    throw new UserError("Could not read .tfai/payments.json. Move that file aside and pull payments again.");
  }
  if (pulledAt !== null && typeof pulledAt !== "string") {
    throw new UserError("Could not read .tfai/payments.json. Move that file aside and pull payments again.");
  }
  const payments = Array.isArray(value.payments)
    ? value.payments.map(parsePayment).filter((row): row is PaymentRecord => row !== null)
    : [];
  return {
    version: 1,
    signedOut: value.signedOut,
    providerId,
    accountLabel,
    pulledAt,
    payments: value.signedOut ? [] : payments,
  };
}

export async function loadPaymentSnapshot(cwd: string): Promise<PaymentSnapshot | null> {
  let raw: string;
  try {
    raw = await readFile(paymentsPath(cwd), "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw err;
  }
  try {
    return parseSnapshot(JSON.parse(raw) as unknown);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError("Could not read .tfai/payments.json. Move that file aside and pull payments again.");
  }
}

async function savePaymentSnapshot(cwd: string, snapshot: PaymentSnapshot): Promise<void> {
  assertSafeCwd(cwd);
  const dir = path.join(cwd, ".tfai");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const safe: PaymentSnapshot = {
    version: 1,
    signedOut: snapshot.signedOut,
    providerId: snapshot.providerId,
    accountLabel: snapshot.accountLabel,
    pulledAt: snapshot.pulledAt,
    payments: snapshot.payments.map((payment) => ({
      id: payment.id,
      createdAt: payment.createdAt,
      amountMinor: payment.amountMinor,
      refundedMinor: payment.refundedMinor,
      currency: payment.currency,
      status: payment.status,
      description: payment.description,
    })),
  };
  await writeAtomic(paymentsPath(cwd), `${JSON.stringify(safe, null, 2)}\n`);
}

function withConnector(workspace: Workspace, connector: ConnectorState, nowIso: string): Workspace {
  const connectors = workspace.connectors.filter((entry) => entry.providerId !== connector.providerId);
  connectors.push(connector);
  return { ...workspace, connectors, updatedAt: nowIso };
}

async function storePull(
  cwd: string,
  workspace: Workspace,
  connector: ConnectorState,
  pulled: { providerId: PaymentProviderId; accountLabel: string; payments: PaymentRecord[] },
  now: Date,
): Promise<PaymentDashboardState> {
  const pulledAt = now.toISOString();
  const snapshot: PaymentSnapshot = {
    version: 1,
    signedOut: false,
    providerId: pulled.providerId,
    accountLabel: pulled.accountLabel,
    pulledAt,
    payments: pulled.payments,
  };
  await saveWorkspace(cwd, withConnector(workspace, connector, pulledAt));
  await savePaymentSnapshot(cwd, snapshot);
  return paymentView(
    { ...workspace, connectors: withConnector(workspace, connector, pulledAt).connectors },
    snapshot,
  );
}

export async function loginPayment(options: {
  cwd: string;
  catalog: Catalog;
  body: unknown;
  fetch?: PaymentFetch;
  now?: () => Date;
}): Promise<PaymentDashboardState> {
  const workspace = await requireWorkspace(options.cwd);
  const { providerId, fields, formatOk } = fieldsFromLogin(options.catalog, options.body);
  const now = (options.now ?? (() => new Date()))();
  const connector: ConnectorState = { providerId, status: "ready", fields, formatOk };
  const pulled = await pullFromConnector(connector, options);
  return storePull(options.cwd, workspace, connector, pulled, now);
}

export async function pullPayments(options: {
  cwd: string;
  fetch?: PaymentFetch;
  now?: () => Date;
}): Promise<PaymentDashboardState> {
  const workspace = await requireWorkspace(options.cwd);
  const existing = await loadPaymentSnapshot(options.cwd);
  if (existing?.signedOut) throw new UserError("Sign in to a payment processor first.");
  const connector = readyPaymentConnector(workspace, existing?.providerId ?? null);
  if (!connector) throw new UserError("Sign in to Stripe, Square, or Shopify first.");
  const now = (options.now ?? (() => new Date()))();
  const pulled = await pullFromConnector(connector, options);
  return storePull(options.cwd, workspace, connector, pulled, now);
}

export async function signOutPayment(cwd: string): Promise<PaymentDashboardState> {
  const workspace = await requireWorkspace(cwd);
  await savePaymentSnapshot(cwd, {
    version: 1,
    signedOut: true,
    providerId: null,
    accountLabel: null,
    pulledAt: null,
    payments: [],
  });
  return paymentView(workspace, {
    version: 1,
    signedOut: true,
    providerId: null,
    accountLabel: null,
    pulledAt: null,
    payments: [],
  });
}

export function paymentApiBody(state: PaymentDashboardState): {
  session: PaymentSessionPublic;
  analytics: PaymentAnalytics | null;
} {
  return { session: state.session, analytics: state.analytics };
}
