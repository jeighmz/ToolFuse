import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { UserError } from "./errors.js";
import { GmailSignIn, readGmailClient, type GmailClient, type GmailFetch } from "./gmail.js";
import type { ConnectorState } from "./types.js";

export function importGmailClient(cwd: string, input: string): Promise<GmailClient> {
  // A path dragged from Finder may be quoted or have escaped spaces.
  const file = input.trim().replace(/^(['"])(.*)\1$/, "$2").replace(/\\ /g, " ");
  return readGmailClient(cwd, file.startsWith("~/") ? homedir() + file.slice(1) : file);
}

/** The wizard has no saved workspace yet. Only serve the one-time redirect and callback. */
export async function signInGmail(
  client: GmailClient,
  launch: (localUrl: string) => Promise<void>,
  http?: GmailFetch,
  signal = AbortSignal.timeout(600_000),
): Promise<ConnectorState> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new UserError("Could not start Gmail sign-in.");
    const host = `127.0.0.1:${address.port}`;
    const origin = `http://${host}`;
    const start = `/start/${randomBytes(24).toString("hex")}`;
    const callback = "/oauth/gmail/callback";
    const flow = new GmailSignIn(client, origin + callback, http);
    const params = await new Promise<URLSearchParams>((resolve, reject) => {
      const timeout = () => reject(new UserError("Gmail sign-in timed out. Try again or connect later."));
      if (signal.aborted) return timeout();
      signal.addEventListener("abort", timeout, { once: true });
      server.once("close", () => signal.removeEventListener("abort", timeout));
      server.on("request", (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        if (req.method !== "GET" || req.headers.host !== host) {
          res.writeHead(403).end();
          return;
        }
        if (req.url === start) {
          res.writeHead(302, { location: flow.url }).end();
          return;
        }
        if (!req.url?.startsWith(`${callback}?`)) {
          res.writeHead(404).end();
          return;
        }
        const query = new URLSearchParams(req.url.slice(callback.length));
        if (query.get("state") !== flow.state) {
          res.writeHead(400).end("This sign-in does not match the current ToolFuse setup.");
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<title>ToolFuse</title><script>history.replaceState(null,'','/')</script>Return to the ToolFuse wizard to finish setup. You can close this tab.");
        resolve(query);
      });
      launch(origin + start).catch(reject);
    });
    return flow.complete(params);
  } finally {
    server.close();
  }
}
