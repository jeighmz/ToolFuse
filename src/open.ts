import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { UserError } from "./errors.js";
import { containsSecretLike } from "./redact.js";
import type { VectorStoreConnectInput } from "./vector-store-connect.js";

export type { VectorStoreConnectInput } from "./vector-store-connect.js";

function openUrl(url: string): Promise<void> {
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as unknown;
}

export type RagAskHandler = (
  question: string,
  options?: { storeKind?: string },
) => Promise<{
  answer: string;
  sources: string[];
  store?: {
    kind: string;
    label: string;
    endpoint: string;
    indexName: string;
  };
}>;

export type VectorStorePublicPayload = {
  kind: string;
  label: string;
  endpoint: string;
  indexName: string;
  authMode: string;
  active: boolean;
};

export type VectorStoreConnectHandler = (
  input: VectorStoreConnectInput,
) => Promise<VectorStorePublicPayload>;

export type VectorStoreDisconnectHandler = () => Promise<VectorStorePublicPayload>;

export type VectorStoreStatusHandler = () => Promise<VectorStorePublicPayload>;

export type RagIngestFilePayload = {
  fileName: string;
  contentBase64: string;
  contentType?: string;
};

export type RagIngestHandler = (input: {
  url?: string;
  files?: RagIngestFilePayload[];
}) => Promise<{
  sources: string[];
  chunkCount: number;
  indexed: number;
  indexName: string;
  endpoint: string;
}>;

export type SqlAskHandler = (question: string) => Promise<{
  sql: string;
  columns: string[];
  rows: Record<string, unknown>[];
  answer?: string;
}>;

export type SqlSchemaHandler = () => Promise<{
  dbPath: string;
  tables: Array<{
    name: string;
    columns: Array<{ name: string; type: string; notnull: boolean; pk: boolean }>;
  }>;
}>;

export type SqlRawHandler = (sql: string) => Promise<{
  sql: string;
  columns: string[];
  rows: Record<string, unknown>[];
}>;

export type PaymentApiHandler = () => Promise<unknown>;
export type PaymentLoginHandler = (body: unknown) => Promise<unknown>;

export type DatabaseConnectHandler = (body: unknown) => Promise<unknown>;

export type AutomationOp =
  | "palette"
  | "list"
  | "save"
  | "dry-run"
  | "connect"
  | "inference-read"
  | "inference-save";

export type AutomationHandler = (request: { op: AutomationOp; body?: unknown }) => Promise<unknown>;

/**
 * Serves a single HTML page on 127.0.0.1, opens the system browser, then stops
 * after idleTimeoutMs with no new requests (default 30 minutes) or when the
 * process exits. Returns the local URL.
 *
 * Optional onAsk wires POST /api/rag/ask for the dashboard RAG question box.
 * Optional onVectorStore* wires connect / disconnect / status for external RAG stores.
 * Optional onSqlAsk / onSqlSchema wire text-to-SQL endpoints separately from RAG.
 * Optional onSqlRaw wires POST /api/sql/raw for hard-coded SELECT statements.
 * Optional onPayment* wires sign-in, pull, and sign-out for payment analytics.
 */
export async function serveAndOpenHtml(
  html: string,
  options: {
    idleTimeoutMs?: number;
    openBrowser?: boolean;
    onAsk?: RagAskHandler;
    onVectorStoreConnect?: VectorStoreConnectHandler;
    onVectorStoreDisconnect?: VectorStoreDisconnectHandler;
    onVectorStoreStatus?: VectorStoreStatusHandler;
    onRagIngest?: RagIngestHandler;
    onSqlAsk?: SqlAskHandler;
    onSqlSchema?: SqlSchemaHandler;
    onSqlRaw?: SqlRawHandler;
    onPaymentRead?: PaymentApiHandler;
    onPaymentLogin?: PaymentLoginHandler;
    onPaymentPull?: PaymentApiHandler;
    onPaymentLogout?: PaymentApiHandler;
    onDatabaseConnect?: DatabaseConnectHandler;
    onAutomation?: AutomationHandler;
  } = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60 * 1000;
  const openBrowser = options.openBrowser ?? true;
  const onAsk = options.onAsk;
  const onVectorStoreConnect = options.onVectorStoreConnect;
  const onVectorStoreDisconnect = options.onVectorStoreDisconnect;
  const onVectorStoreStatus = options.onVectorStoreStatus;
  const onRagIngest = options.onRagIngest;
  const onSqlAsk = options.onSqlAsk;
  const onSqlSchema = options.onSqlSchema;
  const onSqlRaw = options.onSqlRaw;
  const onPaymentRead = options.onPaymentRead;
  const onPaymentLogin = options.onPaymentLogin;
  const onPaymentPull = options.onPaymentPull;
  const onPaymentLogout = options.onPaymentLogout;
  const onDatabaseConnect = options.onDatabaseConnect;
  const onAutomation = options.onAutomation;
  let idleTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    const pathOnly = url.split("?")[0] ?? "/";

    if (req.method === "GET" && (pathOnly === "/" || pathOnly === "")) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(html);
      bump();
      return;
    }

    if (req.method === "POST" && pathOnly === "/api/rag/ask") {
      bump();
      void (async () => {
        if (!onAsk) {
          sendJson(res, 501, { error: "RAG ask is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
          const question = typeof record.question === "string" ? record.question.trim() : "";
          const storeKind = typeof record.storeKind === "string" ? record.storeKind.trim() : undefined;
          if (!question) {
            sendJson(res, 400, { error: "Type a question first." });
            return;
          }
          const result = await onAsk(question, storeKind ? { storeKind } : undefined);
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Ask failed.";
          sendJson(res, 500, { error: message });
        }
      })();
      return;
    }

    if (req.method === "GET" && pathOnly === "/api/rag/vector-store") {
      bump();
      void (async () => {
        if (!onVectorStoreStatus) {
          sendJson(res, 501, { error: "Vector store status is not available on this dashboard server." });
          return;
        }
        try {
          const result = await onVectorStoreStatus();
          sendJson(res, 200, { store: result });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not read vector store status.";
          sendJson(res, 500, { error: message });
        }
      })();
      return;
    }

    if (req.method === "POST" && pathOnly === "/api/rag/vector-store") {
      bump();
      void (async () => {
        if (!onVectorStoreConnect) {
          sendJson(res, 501, { error: "Vector store connect is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const input =
            typeof body === "object" && body !== null ? (body as VectorStoreConnectInput) : {};
          const result = await onVectorStoreConnect(input);
          sendJson(res, 200, { store: result });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not connect vector store.";
          sendJson(res, 400, { error: message });
        }
      })();
      return;
    }

    if (req.method === "DELETE" && pathOnly === "/api/rag/vector-store") {
      bump();
      void (async () => {
        if (!onVectorStoreDisconnect) {
          sendJson(res, 501, { error: "Vector store disconnect is not available on this dashboard server." });
          return;
        }
        try {
          const result = await onVectorStoreDisconnect();
          sendJson(res, 200, { store: result });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not disconnect vector store.";
          sendJson(res, 500, { error: message });
        }
      })();
      return;
    }

    if (req.method === "POST" && pathOnly === "/api/rag/ingest") {
      bump();
      void (async () => {
        if (!onRagIngest) {
          sendJson(res, 501, { error: "Document ingest is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
          const url = typeof record.url === "string" ? record.url.trim() : "";
          const filesRaw = Array.isArray(record.files) ? record.files : [];
          const files: RagIngestFilePayload[] = [];
          for (const entry of filesRaw) {
            if (typeof entry !== "object" || entry === null) continue;
            const file = entry as Record<string, unknown>;
            if (typeof file.fileName !== "string" || typeof file.contentBase64 !== "string") continue;
            files.push({
              fileName: file.fileName,
              contentBase64: file.contentBase64,
              contentType: typeof file.contentType === "string" ? file.contentType : undefined,
            });
          }
          if (!url && files.length === 0) {
            sendJson(res, 400, { error: "Drop a document or paste a URL first." });
            return;
          }
          const result = await onRagIngest({ url: url || undefined, files });
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Ingest failed.";
          sendJson(res, 400, { error: message });
        }
      })();
      return;
    }

    if (req.method === "POST" && pathOnly === "/api/database/connector") {
      bump();
      void (async () => {
        if (!onDatabaseConnect) {
          sendJson(res, 501, { error: "Database configuration is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const result = await onDatabaseConnect(body);
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not save the database connection.";
          sendJson(res, err instanceof UserError ? 400 : 500, { error: message });
        }
      })();
      return;
    }

    if (req.method === "GET" && pathOnly === "/api/sql/schema") {
      bump();
      void (async () => {
        if (!onSqlSchema) {
          sendJson(res, 501, { error: "SQL schema is not available on this dashboard server." });
          return;
        }
        try {
          const result = await onSqlSchema();
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Schema lookup failed.";
          sendJson(res, 500, { error: message });
        }
      })();
      return;
    }

    if (req.method === "POST" && pathOnly === "/api/sql/ask") {
      bump();
      void (async () => {
        if (!onSqlAsk) {
          sendJson(res, 501, { error: "SQL ask is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const question =
            typeof body === "object" && body !== null && "question" in body && typeof (body as { question: unknown }).question === "string"
              ? (body as { question: string }).question.trim()
              : "";
          if (!question) {
            sendJson(res, 400, { error: "Type a question first." });
            return;
          }
          const result = await onSqlAsk(question);
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "SQL ask failed.";
          sendJson(res, 500, { error: message });
        }
      })();
      return;
    }

    const runPayment = (handler: PaymentApiHandler | PaymentLoginHandler | undefined, withBody: boolean): void => {
      bump();
      void (async () => {
        if (!handler) {
          sendJson(res, 501, { error: "Payment analytics is not available on this dashboard server." });
          return;
        }
        try {
          const result = withBody ? await (handler as PaymentLoginHandler)(await readJsonBody(req)) : await (handler as PaymentApiHandler)();
          sendJson(res, 200, result);
        } catch (err) {
          if (err instanceof SyntaxError) {
            sendJson(res, 400, { error: "Could not read that request." });
            return;
          }
          const fallback = "Payment request failed.";
          const message = err instanceof Error && err.message && !containsSecretLike(err.message) ? err.message : fallback;
          sendJson(res, err instanceof UserError ? 400 : 500, { error: message });
        }
      })();
    };

    if (req.method === "GET" && pathOnly === "/api/payments") {
      runPayment(onPaymentRead, false);
      return;
    }
    if (req.method === "POST" && pathOnly === "/api/payments/login") {
      runPayment(onPaymentLogin, true);
      return;
    }
    if (req.method === "POST" && pathOnly === "/api/payments/pull") {
      runPayment(onPaymentPull, false);
      return;
    }
    if (req.method === "POST" && pathOnly === "/api/payments/logout") {
      runPayment(onPaymentLogout, false);
      return;
    }

    const automationOp = ((): { op: AutomationOp; withBody: boolean } | null => {
      if (req.method === "GET" && pathOnly === "/api/automations/palette") return { op: "palette", withBody: false };
      if (req.method === "GET" && pathOnly === "/api/automations") return { op: "list", withBody: false };
      if (req.method === "POST" && pathOnly === "/api/automations") return { op: "save", withBody: true };
      if (req.method === "POST" && pathOnly === "/api/automations/dry-run") return { op: "dry-run", withBody: true };
      if (req.method === "POST" && pathOnly === "/api/automations/connect") return { op: "connect", withBody: true };
      if (req.method === "GET" && pathOnly === "/api/automations/inference") return { op: "inference-read", withBody: false };
      if (req.method === "POST" && pathOnly === "/api/automations/inference") return { op: "inference-save", withBody: true };
      return null;
    })();

    if (automationOp) {
      bump();
      void (async () => {
        if (!onAutomation) {
          sendJson(res, 501, { error: "Automations are not available on this dashboard server." });
          return;
        }
        try {
          const body = automationOp.withBody ? await readJsonBody(req) : undefined;
          const result = await onAutomation({ op: automationOp.op, body });
          sendJson(res, 200, result);
        } catch (err) {
          if (err instanceof SyntaxError) {
            sendJson(res, 400, { error: "Could not read that request." });
            return;
          }
          const fallback = "Automation request failed.";
          const message = err instanceof Error && err.message && !containsSecretLike(err.message) ? err.message : fallback;
          sendJson(res, err instanceof UserError ? 400 : 500, { error: message });
        }
      })();
      return;
    }

    if (req.method === "POST" && pathOnly === "/api/sql/raw") {
      bump();
      void (async () => {
        if (!onSqlRaw) {
          sendJson(res, 501, { error: "Raw SQL is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const sql =
            typeof body === "object" && body !== null && "sql" in body && typeof (body as { sql: unknown }).sql === "string"
              ? (body as { sql: string }).sql.trim()
              : "";
          if (!sql) {
            sendJson(res, 400, { error: "Type a SQL statement first." });
            return;
          }
          const result = await onSqlRaw(sql);
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Raw SQL failed.";
          sendJson(res, 500, { error: message });
        }
      })();
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (idleTimer) clearTimeout(idleTimer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  const bump = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      void close();
    }, idleTimeoutMs);
    idleTimer.unref?.();
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo | null;
  if (!address) {
    await close();
    throw new UserError("Could not start the local dashboard. Close other local servers and try again.");
  }
  const localUrl = `http://127.0.0.1:${address.port}/`;
  bump();

  if (openBrowser) {
    try {
      await openUrl(localUrl);
    } catch {
      // Caller still gets the URL to open manually.
    }
  }

  return { url: localUrl, close };
}
