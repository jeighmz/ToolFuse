import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadCatalog } from "./catalog.js";
import { UserError } from "./errors.js";
import { serveAndOpenHtml } from "./open.js";
import {
  loadPaymentSnapshot,
  loginPayment,
  paymentApiBody,
  paymentView,
  paymentsPath,
  pullPayments,
  signOutPayment,
  type PaymentFetch,
} from "./payments.js";
import { loadWorkspace, saveWorkspace } from "./store.js";
import { parts } from "./test-fixtures.ts";
import type { Workspace } from "./types.js";

const secret = parts("sk_", "test_", "paymentsuitekey1");
const leaked = parts("sk_", "live_", "abcdefghij");
const now = () => new Date("2026-12-12T15:00:00.000Z");
const paidAt = Date.parse("2026-12-10T12:00:00.000Z") / 1000;
const refundAt = Date.parse("2026-12-09T12:00:00.000Z") / 1000;

function workspace(): Workspace {
  return {
    version: 1,
    name: "Northside Dental",
    businessType: "local-service",
    mode: "quick",
    createdAt: "2026-12-02T15:00:00.000Z",
    updatedAt: "2026-12-02T15:00:00.000Z",
    catalogVersion: 1,
    connectors: [],
    services: [],
  };
}

function jsonResponse(status: number, body: unknown): Awaited<ReturnType<PaymentFetch>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function stripeFetch(calls: string[]): PaymentFetch {
  return async (url) => {
    calls.push(url);
    if (url.includes("/v1/account")) {
      return jsonResponse(200, {
        settings: { dashboard: { display_name: "Northside Dental" } },
        business_profile: { name: "Northside" },
      });
    }
    if (url.includes("/v1/charges")) {
      return jsonResponse(200, {
        data: [
          {
            id: "ch_paid",
            amount: 5000,
            amount_refunded: 0,
            currency: "usd",
            created: paidAt,
            status: "succeeded",
            description: "Cleaning",
          },
          {
            id: "ch_refund",
            amount: 2000,
            amount_refunded: 2000,
            currency: "usd",
            created: refundAt,
            status: "succeeded",
            refunded: true,
            description: "Returned visit",
          },
          {
            id: "ch_fail",
            amount: 900,
            currency: "usd",
            created: paidAt,
            status: "failed",
            description: "Declined",
          },
          {
            id: "ch_note",
            amount: 100,
            amount_refunded: 0,
            currency: "usd",
            created: paidAt,
            status: "succeeded",
            description: `note ${leaked} extra`,
          },
        ],
      });
    }
    return jsonResponse(404, {});
  };
}

async function tempProject(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "tfai-pay-"));
}

test("dashboard login pulls Stripe charges and keeps the key out of the snapshot", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, workspace());
  const calls: string[] = [];
  const state = await loginPayment({
    cwd,
    catalog: loadCatalog(),
    body: { providerId: "stripe", secretKey: secret },
    fetch: stripeFetch(calls),
    now,
  });
  assert.equal(state.session.loggedIn, true);
  assert.equal(state.session.label, "Stripe");
  assert.equal(state.session.accountLabel, "Northside Dental");
  assert.equal(state.analytics?.netMinor, 5100);
  assert.equal(state.analytics?.grossMinor, 7100);
  assert.equal(state.analytics?.refundedMinor, 2000);
  assert.equal(state.analytics?.failed, 1);
  assert.equal(state.analytics?.recent.find((row) => row.id === "ch_note")?.description, "Payment");
  assert.ok(calls.some((url) => url.includes("api.stripe.com/v1/charges")));

  const raw = await readFile(paymentsPath(cwd), "utf8");
  assert.equal(raw.includes(secret), false);
  assert.equal(raw.includes(leaked), false);
  const saved = await loadWorkspace(cwd);
  assert.equal(saved?.connectors.find((row) => row.providerId === "stripe")?.fields.secretKey, secret);
  assert.equal(JSON.stringify(paymentApiBody(state)).includes(secret), false);
});

test("a wizard Stripe key starts signed in and pull does not require a second login", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, {
    ...workspace(),
    connectors: [{ providerId: "stripe", status: "ready", fields: { secretKey: secret }, formatOk: true }],
  });
  const before = paymentView((await loadWorkspace(cwd))!, await loadPaymentSnapshot(cwd));
  assert.equal(before.session.loggedIn, true);
  assert.equal(before.analytics, null);
  assert.equal(before.autopull, true);

  const calls: string[] = [];
  const after = await pullPayments({ cwd, fetch: stripeFetch(calls), now });
  assert.equal(after.session.loggedIn, true);
  assert.equal(after.analytics?.accountLabel, "Northside Dental");
  assert.equal(after.analytics?.count, 4);
  assert.ok(calls.length > 0);
  const raw = await readFile(paymentsPath(cwd), "utf8");
  assert.equal(raw.includes(secret), false);
});

test("sign out closes analytics and leaves the plan key in place", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, {
    ...workspace(),
    connectors: [{ providerId: "stripe", status: "ready", fields: { secretKey: secret }, formatOk: true }],
  });
  await pullPayments({ cwd, fetch: stripeFetch([]), now });
  const signedOut = await signOutPayment(cwd);
  assert.equal(signedOut.session.loggedIn, false);
  assert.equal(signedOut.analytics, null);
  const saved = await loadWorkspace(cwd);
  assert.equal(saved?.connectors.find((row) => row.providerId === "stripe")?.fields.secretKey, secret);
  const view = paymentView(saved!, await loadPaymentSnapshot(cwd));
  assert.equal(view.session.loggedIn, false);
  await assert.rejects(() => pullPayments({ cwd, fetch: stripeFetch([]), now }), /Sign in to a payment processor first/);
});

test("rejects a Stripe key with the wrong shape before calling Stripe", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, workspace());
  const calls: string[] = [];
  await assert.rejects(
    () =>
      loginPayment({
        cwd,
        catalog: loadCatalog(),
        body: { providerId: "stripe", secretKey: "not-a-key" },
        fetch: stripeFetch(calls),
        now,
      }),
    (err: unknown) => err instanceof UserError && /usual shape/.test(err.message),
  );
  assert.equal(calls.length, 0);
});

test("Square login falls back to the sandbox host", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, workspace());
  const calls: string[] = [];
  const fetchImpl: PaymentFetch = async (url) => {
    calls.push(url);
    if (url.startsWith("https://connect.squareup.com")) return jsonResponse(401, { errors: [] });
    if (url.endsWith("/v2/locations")) return jsonResponse(200, { locations: [{ name: "Front desk" }] });
    if (url.includes("/v2/payments")) {
      return jsonResponse(200, {
        payments: [
          {
            id: "sq_1",
            created_at: "2026-12-10T12:00:00.000Z",
            status: "COMPLETED",
            amount_money: { amount: 2500, currency: "USD" },
            note: "Haircut",
          },
        ],
      });
    }
    return jsonResponse(404, {});
  };
  const state = await loginPayment({
    cwd,
    catalog: loadCatalog(),
    body: { providerId: "square", accessToken: "sandbox-token-square-1" },
    fetch: fetchImpl,
    now,
  });
  assert.equal(state.session.label, "Square");
  assert.equal(state.session.accountLabel, "Front desk");
  assert.equal(state.analytics?.netMinor, 2500);
  assert.ok(calls.some((url) => url.startsWith("https://connect.squareupsandbox.com")));
  const raw = await readFile(paymentsPath(cwd), "utf8");
  assert.equal(raw.includes("sandbox-token-square-1"), false);
});

test("Shopify login reads orders and refuses a non-shop domain", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, workspace());
  const calls: string[] = [];
  const fetchImpl: PaymentFetch = async (url) => {
    calls.push(url);
    if (url.endsWith("/shop.json")) return jsonResponse(200, { shop: { name: "Northside Shoes" } });
    if (url.includes("/orders.json")) {
      return jsonResponse(200, {
        orders: [
          {
            id: 1001,
            name: "#1001",
            created_at: "2026-12-10T12:00:00.000Z",
            currency: "USD",
            total_price: "42.00",
            current_total_price: "42.00",
            financial_status: "paid",
          },
        ],
      });
    }
    return jsonResponse(404, {});
  };
  const state = await loginPayment({
    cwd,
    catalog: loadCatalog(),
    body: {
      providerId: "shopify",
      adminAccessToken: parts("shpat_", "abc123"),
      shopDomain: "Northside.myshopify.com",
    },
    fetch: fetchImpl,
    now,
  });
  assert.equal(state.session.accountLabel, "Northside Shoes");
  assert.equal(state.analytics?.netMinor, 4200);
  assert.equal(state.analytics?.recent[0]?.description, "#1001");
  assert.ok(calls.every((url) => url.startsWith("https://northside.myshopify.com/")));
  await assert.rejects(
    () =>
      loginPayment({
        cwd,
        catalog: loadCatalog(),
        body: { providerId: "shopify", adminAccessToken: parts("shpat_", "abc123"), shopDomain: "evil.example.com" },
        fetch: fetchImpl,
        now,
      }),
    /myshopify\.com/,
  );
});

test("POST /api/payments/login returns analytics and hides the key", async () => {
  const cwd = await tempProject();
  await saveWorkspace(cwd, workspace());
  const { url, close } = await serveAndOpenHtml("<html></html>", {
    openBrowser: false,
    onPaymentLogin: async (body) =>
      paymentApiBody(
        await loginPayment({
          cwd,
          catalog: loadCatalog(),
          body,
          fetch: stripeFetch([]),
          now,
        }),
      ),
  });
  try {
    const ok = await fetch(`${url}api/payments/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "stripe", secretKey: secret }),
    });
    assert.equal(ok.status, 200);
    const text = await ok.text();
    assert.equal(text.includes(secret), false);
    const body = JSON.parse(text) as { session: { loggedIn: boolean; label: string }; analytics: { netMinor: number } };
    assert.equal(body.session.loggedIn, true);
    assert.equal(body.session.label, "Stripe");
    assert.equal(body.analytics.netMinor, 5100);

    const bad = await fetch(`${url}api/payments/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "stripe", secretKey: "nope" }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await close();
  }
});
