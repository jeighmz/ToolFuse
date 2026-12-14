import { readFile } from "node:fs/promises";
import { findProvider, findService } from "./catalog.js";
import { openStructuredDatabase } from "./db-registry.js";
import { UserError } from "./errors.js";
import { checkGmail } from "./gmail.js";
import { isLocalNoKeyProvider, providerRequiresCloudCredential, serviceGap } from "./plan.js";
import { containsSecretLike } from "./redact.js";
import { line } from "./text.js";
import type {
  Catalog,
  CheckOutcome,
  ConnectorCheck,
  ConnectorState,
  ServiceCheck,
  TestReport,
  Workspace,
} from "./types.js";

export type HttpResponse = {
  status: number;
  ok: boolean;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

export type CheckDeps = {
  cwd?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<HttpResponse>;
  now?: () => Date;
  readFile?: (path: string) => Promise<string>;
  checkPostgres?: (connectionString: string) => Promise<void>;
  checkMysql?: (connectionString: string) => Promise<void>;
  checkMongodb?: (connectionString: string) => Promise<void>;
  checkSqlite?: (filePath: string) => Promise<void>;
};

function safeConnectorDetail(err: unknown, fallback: string): string {
  if (err instanceof UserError && err.message && !containsSecretLike(err.message)) return err.message;
  return fallback;
}

function scrub(message: string): string {
  if (!containsSecretLike(message)) return message;
  return "The check failed. Details were hidden because they looked like a secret.";
}

function outcomeMark(outcome: CheckOutcome): string {
  if (outcome === "pass") return "+";
  if (outcome === "fail") return "!";
  if (outcome === "pending") return "~";
  return "·";
}

async function pingStructured(
  providerId: string,
  fields: Record<string, string>,
  deps: CheckDeps,
): Promise<void> {
  const db = await openStructuredDatabase(providerId, fields, {
    fetch: deps.fetch,
    readFile: deps.readFile,
    now: deps.now,
  });
  await db.ping();
}

function http(deps: CheckDeps) {
  return deps.fetch ?? (globalThis.fetch as CheckDeps["fetch"])!;
}

async function getJson(response: HttpResponse): Promise<Record<string, unknown> | null> {
  try {
    const value = await response.json();
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

async function probeHttp(
  deps: CheckDeps,
  url: string,
  init: RequestInit,
  okMessage: string,
  failMessage: (status: number) => string,
): Promise<{ outcome: CheckOutcome; summary: string; detail: string }> {
  try {
    const response = await http(deps)(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (response.ok) {
      return { outcome: "pass", summary: "Works", detail: okMessage };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        outcome: "fail",
        summary: "Key refused",
        detail: failMessage(response.status),
      };
    }
    return {
      outcome: "fail",
      summary: "Did not answer",
      detail: scrub(`The service returned HTTP ${response.status}.`),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.name : "Error";
    return {
      outcome: "fail",
      summary: "Could not reach it",
      detail: scrub(
        reason === "TimeoutError" || reason === "AbortError"
          ? "The check timed out. Confirm the tool is online and try again."
          : "Could not reach the tool. Check the network and try again.",
      ),
    };
  }
}

async function checkReadyConnector(
  connector: ConnectorState,
  catalog: Catalog,
  deps: CheckDeps,
): Promise<Omit<ConnectorCheck, "checkedAt">> {
  const provider = findProvider(catalog, connector.providerId);
  const label = provider?.label ?? connector.providerId;
  const fields = connector.fields;

  if (!provider) {
    return {
      providerId: connector.providerId,
      label,
      outcome: "fail",
      summary: "Unknown tool",
      detail: "This tool is no longer on the list.",
    };
  }

  if (connector.providerId === "gmail") {
    try {
      await checkGmail(deps.cwd ?? process.cwd(), fields, deps.fetch);
      return {
        providerId: "gmail", label, outcome: "pass", summary: "Works",
        detail: "Gmail confirmed read-only access. No messages were fetched.",
      };
    } catch (error) {
      return {
        providerId: "gmail", label, outcome: "fail", summary: "Gmail unavailable",
        detail: safeConnectorDetail(error, "Reconnect Gmail from the dashboard."),
      };
    }
  }
  if (provider.auth.type === "oauth") {
    return {
      providerId: connector.providerId,
      label,
      outcome: "pending",
      summary: "Sign-in later",
      detail: "This tool needs browser sign-in. That step is not available yet.",
    };
  }

  switch (connector.providerId) {
    case "postgres":
    case "supabase": {
      const connectionString = fields.connectionString;
      if (!connectionString) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing URL",
          detail: "No database URL is on file.",
        };
      }
      try {
        if (deps.checkPostgres) await deps.checkPostgres(connectionString);
        else await pingStructured(connector.providerId, fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "We opened a short database connection and closed it.",
        };
      } catch (err) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not connect",
          detail: scrub(
            err instanceof Error
              ? "The database refused the connection. Check the URL, password, and that the database is reachable."
              : "The database refused the connection.",
          ),
        };
      }
    }
    case "mysql": {
      const connectionString = fields.connectionString;
      if (!connectionString) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing URL",
          detail: "No database URL is on file.",
        };
      }
      try {
        if (deps.checkMysql) await deps.checkMysql(connectionString);
        else await pingStructured("mysql", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "We opened a short MySQL connection and closed it.",
        };
      } catch {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not connect",
          detail: "MySQL refused the connection. Check the URL and password.",
        };
      }
    }
    case "mongodb": {
      const connectionString = fields.connectionString;
      if (!connectionString) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing URL",
          detail: "No database URL is on file.",
        };
      }
      try {
        if (deps.checkMongodb) await deps.checkMongodb(connectionString);
        else await pingStructured("mongodb", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "MongoDB answered a ping.",
        };
      } catch {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not connect",
          detail: "MongoDB refused the connection. Check the URL and network access.",
        };
      }
    }
    case "sqlite": {
      const filePath = fields.filePath;
      if (!filePath) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing file",
          detail: "No SQLite file path is on file.",
        };
      }
      try {
        if (deps.checkSqlite) await deps.checkSqlite(filePath);
        else await pingStructured("sqlite", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "The SQLite file opened and answered a simple query.",
        };
      } catch {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not open",
          detail: "Could not open that SQLite file. Check the path and permissions.",
        };
      }
    }
    case "cosmos": {
      const endpoint = fields.endpoint?.trim();
      const accountKey = fields.accountKey?.trim();
      if (!endpoint || !accountKey) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing details",
          detail: "Cosmos DB needs the account URI and the primary key.",
        };
      }
      try {
        await pingStructured("cosmos", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "Cosmos DB accepted the key and listed databases.",
        };
      } catch (err) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not connect",
          detail: safeConnectorDetail(
            err,
            "Cosmos DB refused the connection. Check the URI, the key, and the firewall.",
          ),
        };
      }
    }
    case "firestore": {
      const projectId = fields.projectId?.trim();
      const serviceAccountPath = fields.serviceAccountPath?.trim();
      if (!projectId || !serviceAccountPath) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing details",
          detail: "Firestore needs a project id and a service account file.",
        };
      }
      try {
        await pingStructured("firestore", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: `Firestore accepted the service account for project ${projectId}.`,
        };
      } catch (err) {
        const message = safeConnectorDetail(err, "Could not reach Firestore. Check the project id and the service account file.");
        const summary = /could not read/i.test(message)
          ? "Could not read file"
          : /does not look like/i.test(message)
            ? "File looks wrong"
            : /that key is for project/i.test(message)
              ? "Project mismatch"
              : "Could not connect";
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary,
          detail: message,
        };
      }
    }
    case "excel": {
      const filePath = fields.filePath?.trim();
      if (!filePath) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing file",
          detail: "No Excel file path is on file.",
        };
      }
      try {
        await pingStructured("excel", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "The Excel file opened.",
        };
      } catch (err) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not open",
          detail: safeConnectorDetail(err, "Could not open that Excel file. Check the path and that it is an .xlsx workbook."),
        };
      }
    }
    case "sheets": {
      const spreadsheetId = fields.spreadsheetId?.trim();
      const serviceAccountPath = fields.serviceAccountPath?.trim();
      if (!spreadsheetId || !serviceAccountPath) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing details",
          detail: "Google Sheets needs the spreadsheet link and a service account file.",
        };
      }
      try {
        await pingStructured("sheets", fields, deps);
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "Works",
          detail: "Google Sheets accepted the service account and opened the spreadsheet.",
        };
      } catch (err) {
        const message = safeConnectorDetail(
          err,
          "Could not reach Google Sheets. Check the link, the service account file, and that the sheet is shared with that account.",
        );
        const summary = /could not read/i.test(message)
          ? "Could not read file"
          : /does not look like/i.test(message)
            ? "File looks wrong"
            : /paste the google sheets link/i.test(message)
              ? "Link looks wrong"
              : "Could not connect";
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary,
          detail: message,
        };
      }
    }
    case "firebase": {
      const serviceAccountPath = fields.serviceAccountPath;
      if (!serviceAccountPath) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing file",
          detail: "No service account file path is on file.",
        };
      }
      try {
        const raw = await (deps.readFile ?? ((p: string) => readFile(p, "utf8")))(serviceAccountPath);
        const parsed = JSON.parse(raw) as { type?: string; project_id?: string };
        if (parsed.type !== "service_account" || !parsed.project_id) {
          return {
            providerId: connector.providerId,
            label,
            outcome: "fail",
            summary: "File looks wrong",
            detail: "That JSON does not look like a Firebase service account key.",
          };
        }
        return {
          providerId: connector.providerId,
          label,
          outcome: "pass",
          summary: "File looks good",
          detail: `Found a service account for project ${parsed.project_id}. Live Firebase calls come in a later step.`,
        };
      } catch {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not read file",
          detail: "Could not read that service account file. Check the path.",
        };
      }
    }
    case "stripe": {
      const secretKey = fields.secretKey;
      if (!secretKey) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing key",
          detail: "No Stripe key is on file.",
        };
      }
      const auth = Buffer.from(`${secretKey}:`).toString("base64");
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://api.stripe.com/v1/account",
          { headers: { authorization: `Basic ${auth}` } },
          "Stripe accepted the key and returned the account.",
          () => "Stripe refused this key. Confirm it is a restricted or secret key from the Dashboard.",
        )),
      };
    }
    case "twilio": {
      const accountSid = fields.accountSid;
      const authToken = fields.authToken;
      if (!accountSid || !authToken) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing details",
          detail: "Twilio needs both an Account SID and an auth token.",
        };
      }
      const auth = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}.json`,
          { headers: { authorization: `Basic ${auth}` } },
          "Twilio accepted the Account SID and auth token.",
          () => "Twilio refused these credentials. Check the Account SID and auth token on the Console home.",
        )),
      };
    }
    case "slack": {
      const botToken = fields.botToken;
      if (!botToken) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing token",
          detail: "No Slack bot token is on file.",
        };
      }
      try {
        const response = await http(deps)("https://slack.com/api/auth.test", {
          method: "POST",
          headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
          signal: AbortSignal.timeout(10_000),
        });
        const body = await getJson(response);
        if (body?.ok === true) {
          return {
            providerId: connector.providerId,
            label,
            outcome: "pass",
            summary: "Works",
            detail: "Slack accepted the bot token.",
          };
        }
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Key refused",
          detail: "Slack refused this bot token. Confirm it starts with xoxb- and still belongs to the app.",
        };
      } catch {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Could not reach it",
          detail: "We could not reach Slack. Check the network and try again.",
        };
      }
    }
    case "shopify": {
      const token = fields.adminAccessToken;
      const shop = fields.shopDomain;
      if (!token || !shop) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing details",
          detail: "Shopify needs both the shop domain and an admin access token.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          `https://${shop}/admin/api/2024-10/shop.json`,
          { headers: { "X-Shopify-Access-Token": token } },
          "Shopify accepted the admin token for this shop.",
          () => "Shopify refused this token. Confirm the shop domain and admin API access token.",
        )),
      };
    }
    case "hubspot": {
      const token = fields.privateAppToken;
      if (!token) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing token",
          detail: "No HubSpot private app token is on file.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://api.hubapi.com/account-info/v3/details",
          { headers: { authorization: `Bearer ${token}` } },
          "HubSpot accepted the private app token.",
          () => "HubSpot refused this token. Confirm the private app still exists and the token was copied fully.",
        )),
      };
    }
    case "notion": {
      const secret = fields.integrationSecret;
      if (!secret) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing secret",
          detail: "No Notion integration secret is on file.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://api.notion.com/v1/users/me",
          {
            headers: {
              authorization: `Bearer ${secret}`,
              "Notion-Version": "2022-06-28",
            },
          },
          "Notion accepted the integration secret.",
          () => "Notion refused this secret. Confirm the integration still exists and shared pages are connected.",
        )),
      };
    }
    case "airtable": {
      const token = fields.personalAccessToken;
      if (!token) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing token",
          detail: "No Airtable personal access token is on file.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://api.airtable.com/v0/meta/whoami",
          { headers: { authorization: `Bearer ${token}` } },
          "Airtable accepted the personal access token.",
          () => "Airtable refused this token. Confirm the scopes cover the bases you need.",
        )),
      };
    }
    case "calendly": {
      const token = fields.personalAccessToken;
      if (!token) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing token",
          detail: "No Calendly personal access token is on file.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://api.calendly.com/users/me",
          { headers: { authorization: `Bearer ${token}` } },
          "Calendly accepted the personal access token.",
          () => "Calendly refused this token. Create a new personal access token under API and webhooks.",
        )),
      };
    }
    case "square": {
      const token = fields.accessToken;
      if (!token) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing token",
          detail: "No Square access token is on file.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://connect.squareup.com/v2/locations",
          { headers: { authorization: `Bearer ${token}`, "Square-Version": "2024-10-17" } },
          "Square accepted the access token.",
          () => "Square refused this token. Confirm you used the sandbox or production token that matches this shop.",
        )),
      };
    }
    case "webflow": {
      const token = fields.apiToken;
      if (!token) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing token",
          detail: "No Webflow API token is on file.",
        };
      }
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          "https://api.webflow.com/v2/token/authorized_by",
          { headers: { authorization: `Bearer ${token}` } },
          "Webflow accepted the API token.",
          () => "Webflow refused this token. Confirm site API access is still enabled.",
        )),
      };
    }
    case "wordpress": {
      const siteUrl = fields.siteUrl?.replace(/\/$/, "");
      const username = fields.username;
      const password = fields.applicationPassword;
      if (!siteUrl || !username || !password) {
        return {
          providerId: connector.providerId,
          label,
          outcome: "fail",
          summary: "Missing details",
          detail: "WordPress needs the site URL, username, and application password.",
        };
      }
      const auth = Buffer.from(`${username}:${password}`).toString("base64");
      return {
        providerId: connector.providerId,
        label,
        ...(await probeHttp(
          deps,
          `${siteUrl}/wp-json/wp/v2/users/me`,
          { headers: { authorization: `Basic ${auth}` } },
          "WordPress accepted the application password.",
          () => "WordPress refused these credentials. Confirm the application password still exists for that user.",
        )),
      };
    }
    default:
      return {
        providerId: connector.providerId,
        label,
        outcome: "skip",
        summary: "No live check yet",
        detail: "This tool is on file, but there is no live check for it yet.",
      };
  }
}

async function checkConnector(
  connector: ConnectorState,
  catalog: Catalog,
  deps: CheckDeps,
  checkedAt: string,
): Promise<ConnectorCheck> {
  const provider = findProvider(catalog, connector.providerId);
  const label = provider?.label ?? connector.providerId;
  if (connector.status === "skipped") {
    if (!providerRequiresCloudCredential(provider)) {
      return {
        providerId: connector.providerId,
        label,
        outcome: "skip",
        summary: "Local · no key needed",
        detail:
          "This is a local tool (for example SQLite). It does not use a cloud API key, so nothing is missing for a key check.",
        checkedAt,
      };
    }
    return {
      providerId: connector.providerId,
      label,
      outcome: "skip",
      summary: "No key yet",
      detail: "This tool is on the plan, but no key is on file yet.",
      checkedAt,
    };
  }
  if (connector.status === "pending-oauth") {
    return {
      providerId: connector.providerId,
      label,
      outcome: "pending",
      summary: connector.providerId === "gmail" ? "Sign-in needed" : "Sign-in later",
      detail: connector.providerId === "gmail"
        ? "Set up Gmail in the wizard or dashboard, then run tfai test again."
        : "This tool still needs browser sign-in before it can be checked.",
      checkedAt,
    };
  }
  const result = await checkReadyConnector(connector, catalog, deps);
  return { ...result, checkedAt };
}

function serviceCheckFromConnectors(
  serviceId: string,
  workspace: Workspace,
  catalog: Catalog,
  connectorResults: readonly ConnectorCheck[],
  checkedAt: string,
): ServiceCheck {
  const service = findService(catalog, serviceId);
  const label = service?.label ?? serviceId;
  if (!service) {
    return {
      serviceId,
      label,
      outcome: "fail",
      summary: "Unknown service",
      detail: "This service is no longer on the list.",
      checkedAt,
    };
  }

  const gap = serviceGap(service, workspace.connectors, catalog);
  if (gap) {
    return {
      serviceId,
      label,
      outcome: "fail",
      summary: "Not ready",
      detail: `Still waiting on ${gap}.`,
      checkedAt,
    };
  }

  const relatedIds = new Set(service.needs.flatMap((need) => need.anyOf));
  const related = connectorResults.filter((result) => relatedIds.has(result.providerId));
  const failed = related.filter((result) => result.outcome === "fail");
  if (failed.length > 0) {
    const names = failed.map((result) => result.label).join(", ");
    return {
      serviceId,
      label,
      outcome: "fail",
      summary: "Connectors failed",
      detail: `${names} did not pass. Fix those tools, then run tfai test again.`,
      checkedAt,
    };
  }

  // Local tools (SQLite / no-secret providers) may be "skip" without blocking the service.
  const pending = related.filter((result) => {
    if (result.outcome === "pending") return true;
    if (result.outcome === "skip" && !isLocalNoKeyProvider(result.providerId, catalog)) return true;
    return false;
  });
  if (pending.length > 0) {
    const names = pending.map((result) => result.label).join(", ");
    return {
      serviceId,
      label,
      outcome: "pending",
      summary: "Waiting on tools",
      detail: `${names} still need a key or sign-in before this service can answer.`,
      checkedAt,
    };
  }

  const localOnly = related.length > 0 && related.every((result) => isLocalNoKeyProvider(result.providerId, catalog));
  return {
    serviceId,
    label,
    outcome: "pass",
    summary: "Ready to answer",
    detail: localOnly
      ? "This service runs locally (for example SQLite + Ollama). No cloud API key is required."
      : "The tools this service needs passed. It turns on in a later apply step — staged and healthy to turn on.",
    checkedAt,
  };
}

export async function runTests(
  workspace: Workspace,
  catalog: Catalog,
  deps: CheckDeps = {},
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<TestReport> {
  const checkedAt = (deps.now ?? (() => new Date()))().toISOString();
  const connectors: ConnectorCheck[] = [];
  const total = workspace.connectors.length + Math.max(1, workspace.services.length);
  let done = 0;
  for (const connector of workspace.connectors) {
    const provider = findProvider(catalog, connector.providerId);
    onProgress?.(done, total, provider?.label ?? connector.providerId);
    connectors.push(await checkConnector(connector, catalog, deps, checkedAt));
    done += 1;
    onProgress?.(done, total, provider?.label ?? connector.providerId);
  }
  onProgress?.(done, total, "AI services");
  const services = workspace.services.map((serviceId) =>
    serviceCheckFromConnectors(serviceId, workspace, catalog, connectors, checkedAt),
  );
  done = total;
  onProgress?.(done, total, "AI services");
  const all = [...connectors, ...services];
  return {
    version: 1,
    businessName: workspace.name,
    testedAt: checkedAt,
    connectors,
    services,
    passed: all.filter((row) => row.outcome === "pass").length,
    failed: all.filter((row) => row.outcome === "fail").length,
    skipped: all.filter((row) => row.outcome === "skip").length,
    pending: all.filter((row) => row.outcome === "pending").length,
  };
}

export function renderTestReport(report: TestReport): string {
  const lines = [
    `${report.businessName} · connection check`,
    "Results for each tool and AI service on the plan.",
    "",
    "Tools",
  ];
  if (report.connectors.length === 0) lines.push(line("·", "none", "no tools on the plan", 22));
  for (const row of report.connectors) {
    lines.push(line(outcomeMark(row.outcome), row.label, `${row.summary} · ${row.detail}`, 22));
  }
  lines.push("", "AI services");
  if (report.services.length === 0) lines.push(line("·", "none", "no services on the plan", 34));
  for (const row of report.services) {
    lines.push(line(outcomeMark(row.outcome), row.label, `${row.summary} · ${row.detail}`, 34));
  }
  lines.push(
    "",
    `${report.passed} passed · ${report.failed} failed · ${report.pending} pending · ${report.skipped} skipped`,
  );
  if (report.failed > 0) {
    lines.push("Fix the failed tools, then run tfai test again.");
  } else if (report.passed > 0) {
    lines.push("Nothing customer-facing is live yet. These checks only prove the keys work.");
  }
  return lines.join("\n");
}
