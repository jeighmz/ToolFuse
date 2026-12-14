import { createSign } from "node:crypto";
import type { DbFetch } from "./db-connector.js";
import { UserError } from "./errors.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type ServiceAccount = {
  client_email: string;
  private_key: string;
  project_id: string;
};

export function parseServiceAccount(raw: string): ServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UserError("That JSON does not look like a Google service account key.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new UserError("That JSON does not look like a Google service account key.");
  }
  const row = parsed as { type?: unknown; project_id?: unknown; private_key?: unknown; client_email?: unknown };
  if (
    row.type !== "service_account" ||
    typeof row.project_id !== "string" ||
    typeof row.private_key !== "string" ||
    typeof row.client_email !== "string"
  ) {
    throw new UserError("That JSON does not look like a Google service account key.");
  }
  return { project_id: row.project_id, private_key: row.private_key, client_email: row.client_email };
}

export async function googleAccessToken(
  account: ServiceAccount,
  scope: string,
  deps: { fetch: DbFetch; now?: () => Date },
  refusedMessage: string,
): Promise<{ token: string; expiresIn: number }> {
  const now = Math.floor((deps.now ?? (() => new Date()))().getTime() / 1000);
  const assertion = signServiceAccountJwt(account, scope, now);
  const response = await deps.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  if (!response.ok) throw new UserError(refusedMessage);
  const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof body.access_token !== "string" || !body.access_token) throw new UserError(refusedMessage);
  return { token: body.access_token, expiresIn: typeof body.expires_in === "number" ? body.expires_in : 3600 };
}

function signServiceAccountJwt(account: ServiceAccount, scope: string, nowSeconds: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const data = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(data);
  signer.end();
  return `${data}.${signer.sign(account.private_key).toString("base64url")}`;
}

function base64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}
