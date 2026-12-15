import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { UserError } from "./errors.js";
import type { GmailConnector } from "./gmail.js";
import { isGmailView } from "./gmail-intelligence.js";
import type { VectorStoreConnectInput } from "./vector-store-connect.js";

export type { VectorStoreConnectInput } from "./vector-store-connect.js";

export function openUrl(url: string): Promise<void> {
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

function parseRagIngestBody(body: unknown): { url: string; files: RagIngestFilePayload[] } {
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
  return { url, files };
}

export type RagAskHandler = (
  question: string,
  options?: { storeKind?: string },
) => Promise<{
  answer: string;
  sources: Array<{ source: string; score: number }>;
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

export type RagIngestPreviewHandler = (input: {
  url?: string;
  files?: RagIngestFilePayload[];
}) => Promise<{
  embedModel: string;
  totalChunks: number;
  documents: Array<{
    source: string;
    format: string;
    strategy: {
      format: string;
      normalizeInto: string;
      chunking: string;
      embedding: string;
      concern: string;
    };
    currentText: string;
    chunks: Array<{
      index: number;
      headingPath?: string;
      text: string;
      embedText: string;
      charCount: number;
      wordCount?: number;
      pageStart?: number;
      pageEnd?: number;
    }>;
    pipeline: string[];
  }>;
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

export type DatabaseConnectHandler = (body: unknown) => Promise<unknown>;

/**
 * Serves a single HTML page on 127.0.0.1, opens the system browser, then stops
 * after idleTimeoutMs with no new requests (default 30 minutes) or when the
 * process exits. Returns the local URL.
 *
 * Optional onAsk wires POST /api/rag/ask for the dashboard RAG question box.
 * Optional onVectorStore* wires connect / disconnect / status for external RAG stores.
 * Optional onSqlAsk / onSqlSchema wire text-to-SQL endpoints separately from RAG.
 * Optional onSqlRaw wires POST /api/sql/raw for hard-coded SELECT statements.
 */
export async function serveAndOpenHtml(
  html: string | (() => string),
  options: {
    idleTimeoutMs?: number;
    openBrowser?: boolean;
    gmail?: GmailConnector;
    onAsk?: RagAskHandler;
    onVectorStoreConnect?: VectorStoreConnectHandler;
    onVectorStoreDisconnect?: VectorStoreDisconnectHandler;
    onVectorStoreStatus?: VectorStoreStatusHandler;
    onRagIngest?: RagIngestHandler;
    onRagIngestPreview?: RagIngestPreviewHandler;
    onSqlAsk?: SqlAskHandler;
    onSqlSchema?: SqlSchemaHandler;
    onSqlRaw?: SqlRawHandler;
    onDatabaseConnect?: DatabaseConnectHandler;
  } = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60 * 1000;
  const openBrowser = options.openBrowser ?? true;
  const onAsk = options.onAsk;
  const onVectorStoreConnect = options.onVectorStoreConnect;
  const onVectorStoreDisconnect = options.onVectorStoreDisconnect;
  const onVectorStoreStatus = options.onVectorStoreStatus;
  const onRagIngest = options.onRagIngest;
  const onRagIngestPreview = options.onRagIngestPreview;
  const onSqlAsk = options.onSqlAsk;
  const onSqlSchema = options.onSqlSchema;
  const onSqlRaw = options.onSqlRaw;
  const onDatabaseConnect = options.onDatabaseConnect;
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
      res.end(typeof html === "function" ? html() : html);
      bump();
      return;
    }

    const gmail = options.gmail;
    const callback = "/oauth/gmail/callback";
    if (gmail && (pathOnly === callback || pathOnly.startsWith("/api/gmail/"))) {
      bump();
      const origin = `http://127.0.0.1:${req.socket.localPort}`;
      if (req.headers.host !== new URL(origin).host) {
        sendJson(res, 403, { error: "Open the local ToolFuse dashboard." });
        return;
      }
      const cookie = (state: string) =>
        `tfai_gmail=${state}; Path=${callback}; Max-Age=${state ? 600 : 0}; HttpOnly; SameSite=Lax`;
      if (pathOnly === callback && req.method === "GET") {
        const params = new URLSearchParams(url.slice(callback.length));
        const state = req.headers.cookie?.match(/(?:^|;\s*)tfai_gmail=([\w-]+)/)?.[1];
        // Strip Google's code from the address bar; never echo callback parameters.
        void (async () => {
          let result = "connected";
          try {
            await gmail.complete(params, state);
          } catch {
            result = params.get("error") === "access_denied" ? "cancelled" : "failed";
          }
          res.writeHead(303, {
            location: `/?gmail=${result}#gmail`,
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
            "set-cookie": cookie(""),
          });
          res.end();
        })();
        return;
      }
      if (req.method !== "POST" || req.headers.origin !== origin ||
          req.headers["content-type"]?.split(";")[0] !== "application/json") {
        sendJson(res, 403, { error: "Use the local ToolFuse dashboard for Gmail." });
        return;
      }
      void (async () => {
        try {
          if (pathOnly === "/api/gmail/connect") {
            const flow = await gmail.begin(origin + callback);
            res.setHeader("set-cookie", cookie(flow.state));
            sendJson(res, 200, { url: flow.url });
          } else if (pathOnly === "/api/gmail/disconnect") {
            await gmail.disconnect();
            res.setHeader("set-cookie", cookie(""));
            sendJson(res, 200, { connected: false });
          } else if (pathOnly === "/api/gmail/search") {
            const body = await readJsonBody(req);
            const query = body && typeof body === "object" && "query" in body ? body.query : "";
            sendJson(res, 200, await gmail.search(typeof query === "string" ? query : ""));
          } else {
            const view = pathOnly.slice("/api/gmail/".length);
            if (!isGmailView(view)) return sendJson(res, 404, { error: "Unknown Gmail action." });
            sendJson(res, 200, await gmail.report(view));
          }
        } catch (err) {
          sendJson(res, 400, { error: err instanceof UserError ? err.message : "Gmail request failed." });
        }
      })();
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
          const { url, files } = parseRagIngestBody(body);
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

    if (req.method === "POST" && pathOnly === "/api/rag/ingest/preview") {
      bump();
      void (async () => {
        if (!onRagIngestPreview) {
          sendJson(res, 501, { error: "Ingest preview is not available on this dashboard server." });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const { url, files } = parseRagIngestBody(body);
          if (!url && files.length === 0) {
            sendJson(res, 400, { error: "Drop a document or paste a URL first." });
            return;
          }
          const result = await onRagIngestPreview({ url: url || undefined, files });
          sendJson(res, 200, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Preview failed.";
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
