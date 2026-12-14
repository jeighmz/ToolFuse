import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runTests } from "./check.js";
import { loadCatalog } from "./catalog.js";
import { createCosmosConnector } from "./db-cosmos.js";
import { createExcelConnector } from "./db-excel.js";
import { createMongodbConnector } from "./db-mongodb.js";
import { createMysqlConnector } from "./db-mysql.js";
import { createPostgresConnector } from "./db-postgres.js";
import { createSheetsConnector } from "./db-sheets.js";
import { createSqliteConnector } from "./db-sqlite.js";
import { openStructuredDatabase } from "./db-registry.js";
import { parts } from "./test-fixtures.ts";
import type { ServiceAccount } from "./google-service-account.js";
import type { Workspace } from "./types.js";

const shoeDb = fileURLToPath(new URL("../samples/shoe-company/shoe-company.db", import.meta.url));

test("postgres connector describes the host and lists columns without the password", async () => {
  const seen: string[] = [];
  const db = createPostgresConnector(
    { connectionString: parts("postgres", "://", "app", ":", "super", "secret", "password", "@", "localhost:5432/shop") },
    {
      query: async (sql) => {
        seen.push(sql);
        if (sql.startsWith("select 1")) return [{ ok: 1 }];
        return [
          { table_schema: "public", table_name: "orders", column_name: "id", data_type: "integer" },
          { table_schema: "public", table_name: "orders", column_name: "total", data_type: "numeric" },
        ];
      },
    },
  );
  const info = db.describe();
  assert.equal(info.target, "localhost:5432/shop");
  assert.equal(JSON.stringify(info).includes(parts("super", "secret", "password")), false);
  await db.ping();
  const tables = await db.listCollections();
  assert.equal(tables[0]?.name, "orders");
  assert.deepEqual(
    tables[0]?.columns.map((col) => col.name),
    ["id", "total"],
  );
  assert.equal(seen.length, 2);
});

test("mysql connector lists tables from the current database", async () => {
  const db = createMysqlConnector(
    { connectionString: parts("mysql", "://", "shop", ":", "sec", "ret", "@", "db.internal:3306/shop") },
    {
      query: async () => [{ table_name: "products", column_name: "sku", data_type: "varchar" }],
    },
  );
  assert.equal(db.describe().target, "db.internal:3306/shop");
  assert.equal(JSON.stringify(db.describe()).includes(parts("sec", "ret")), false);
  const tables = await db.listCollections();
  assert.equal(tables[0]?.name, "products");
  assert.equal(tables[0]?.columns[0]?.name, "sku");
});

test("mongodb connector samples field names and hides the url password", async () => {
  const db = createMongodbConnector(
    { connectionString: parts("mongodb+srv", "://", "user", ":", "sec", "ret", "@", "cluster.example.net/shop") },
    {
      ping: async () => undefined,
      listCollectionNames: async () => ["orders"],
      sampleFields: async () => ["_id", "total"],
    },
  );
  assert.equal(db.describe().target, "cluster.example.net/shop");
  assert.equal(JSON.stringify(db.describe()).includes(parts("sec", "ret")), false);
  await db.ping();
  const collections = await db.listCollections();
  assert.deepEqual(
    collections[0]?.columns.map((col) => col.name),
    ["_id", "total"],
  );
});

test("sqlite connector reads the shoe-company sample", async () => {
  const db = createSqliteConnector({ filePath: shoeDb });
  assert.equal(db.describe().authMode, "none");
  await db.ping();
  const names = (await db.listCollections()).map((table) => table.name);
  assert.ok(names.includes("customers"));
  assert.ok(names.includes("orders"));
});

test("cosmos connector signs the list-databases request and does not echo the key", async () => {
  const accountKey = Buffer.from("cosmos-test-key-value-32bytes!!").toString("base64");
  let authorization = "";
  let date = "";
  const db = createCosmosConnector(
    { endpoint: "https://northside.documents.azure.com", accountKey },
    {
      fetch: async (url, init) => {
        assert.match(String(url), /\/dbs$/);
        const headers = init?.headers as Record<string, string>;
        authorization = headers.authorization ?? "";
        date = headers["x-ms-date"] ?? "";
        return {
          status: 200,
          ok: true,
          json: async () => ({ Databases: [{ id: "shop" }] }),
          text: async () => "{}",
        };
      },
    },
  );
  assert.equal(db.describe().target, "https://northside.documents.azure.com");
  assert.equal(JSON.stringify(db.describe()).includes(accountKey), false);
  await db.ping();
  const payload = `get\ndbs\n\n${date.toLowerCase()}\n\n`;
  const signature = createHmac("sha256", Buffer.from(accountKey, "base64")).update(payload, "utf8").digest("base64");
  assert.equal(authorization, encodeURIComponent(`type=master&ver=1.0&sig=${signature}`));
});

test("excel connector reads sheet names and the header row", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tfai-excel-"));
  const filePath = path.join(dir, "orders.xlsx");
  try {
    const excel = await import("exceljs");
    const Workbook = excel.Workbook ?? excel.default?.Workbook;
    assert.ok(Workbook);
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet("Orders");
    sheet.addRow(["Order", "Total", "City"]);
    sheet.addRow([1001, 42, "Austin"]);
    await workbook.xlsx.writeFile(filePath);

    const db = createExcelConnector({ filePath });
    const info = db.describe();
    assert.equal(info.kind, "excel");
    assert.equal(info.authMode, "none");
    assert.equal(info.target, filePath);
    await db.ping();
    const tables = await db.listCollections();
    assert.equal(tables[0]?.name, "Orders");
    assert.deepEqual(
      tables[0]?.columns.map((col) => col.name),
      ["Order", "Total", "City"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("google sheets connector lists tabs and header cells without the private key", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const account: ServiceAccount = {
    client_email: "sheets@northside-dental.iam.gserviceaccount.com",
    private_key: pem,
    project_id: "northside-dental",
  };
  const calls: string[] = [];
  const db = createSheetsConnector(
    {
      spreadsheetId: "https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit",
      serviceAccount: account,
    },
    {
      now: () => new Date("2026-12-12T18:00:00.000Z"),
      fetch: async (url, init) => {
        const target = String(url);
        calls.push(`${init?.method ?? "GET"} ${target}`);
        const body = typeof init?.body === "string" ? init.body : "";
        assert.equal(body.includes("PRIVATE KEY"), false);
        assert.equal(body.includes(pem), false);
        if (target.includes("oauth2.googleapis.com/token")) {
          return { status: 200, ok: true, json: async () => ({ access_token: "ya29.test", expires_in: 3600 }), text: async () => "{}" };
        }
        if (target.includes("values:batchGet")) {
          return {
            status: 200,
            ok: true,
            json: async () => ({ valueRanges: [{ values: [["Order", "Total"]] }] }),
            text: async () => "{}",
          };
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ sheets: [{ properties: { title: "Orders" } }] }),
          text: async () => "{}",
        };
      },
    },
  );
  const info = db.describe();
  assert.equal(info.target, "spreadsheets/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms");
  assert.equal(JSON.stringify(info).includes("PRIVATE KEY"), false);
  await db.ping();
  const tables = await db.listCollections();
  assert.equal(tables[0]?.name, "Orders");
  assert.deepEqual(
    tables[0]?.columns.map((col) => col.name),
    ["Order", "Total"],
  );
  assert.ok(calls.some((call) => call.startsWith("POST https://oauth2.googleapis.com/token")));
  assert.equal(calls.join("\n").includes(pem), false);
});

test("tfai test pings excel and google sheets through the registry", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const dir = await mkdtemp(path.join(tmpdir(), "tfai-excel-"));
  const filePath = path.join(dir, "orders.xlsx");
  const account = JSON.stringify({
    type: "service_account",
    project_id: "northside-dental",
    private_key: pem,
    client_email: "sheets@northside-dental.iam.gserviceaccount.com",
  });
  try {
    const excel = await import("exceljs");
    const Workbook = excel.Workbook ?? excel.default?.Workbook;
    assert.ok(Workbook);
    const workbook = new Workbook();
    workbook.addWorksheet("Orders").addRow(["Order"]);
    await workbook.xlsx.writeFile(filePath);

    const catalog = loadCatalog();
    const workspace: Workspace = {
      version: 1,
      name: "Northside Dental",
      businessType: "retail",
      mode: "quick",
      createdAt: "2026-12-12T18:00:00.000Z",
      updatedAt: "2026-12-12T18:00:00.000Z",
      catalogVersion: 1,
      connectors: [
        { providerId: "excel", status: "ready", fields: { filePath }, formatOk: true },
        {
          providerId: "sheets",
          status: "ready",
          fields: {
            spreadsheetId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
            serviceAccountPath: "./secrets/sheets-reader.json",
          },
          formatOk: true,
        },
      ],
      services: [],
    };
    const report = await runTests(workspace, catalog, {
      now: () => new Date("2026-12-12T18:00:00.000Z"),
      readFile: async () => account,
      fetch: async (url) => {
        const target = String(url);
        if (target.includes("oauth2.googleapis.com/token")) {
          return { status: 200, ok: true, json: async () => ({ access_token: "ya29.test", expires_in: 3600 }), text: async () => "{}" };
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ sheets: [{ properties: { title: "Orders" } }] }),
          text: async () => "{}",
        };
      },
    });
    assert.equal(report.connectors.find((row) => row.providerId === "excel")?.outcome, "pass");
    assert.equal(report.connectors.find((row) => row.providerId === "sheets")?.outcome, "pass");
    assert.equal(JSON.stringify(report).includes(pem), false);
    assert.equal(JSON.stringify(report).includes("ya29.test"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("registry opens excel and sheets by provider id", async () => {
  const excel = await openStructuredDatabase("excel", { filePath: "./books/orders.xlsx" });
  assert.equal(excel.kind, "excel");
  const sheets = await openStructuredDatabase(
    "sheets",
    {
      spreadsheetId: "https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit",
      serviceAccountPath: "./secrets/sheets.json",
    },
    {
      readFile: async () =>
        JSON.stringify({
          type: "service_account",
          project_id: "northside-dental",
          private_key: "not-used",
          client_email: "sheets@northside-dental.iam.gserviceaccount.com",
        }),
    },
  );
  assert.equal(sheets.kind, "sheets");
  assert.equal(sheets.describe().target, "spreadsheets/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms");
  assert.equal(JSON.stringify(sheets.describe()).includes("not-used"), false);
});
