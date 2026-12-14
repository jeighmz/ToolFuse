import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { UserError } from "./errors.js";
import {
  askWithSql,
  assertReadOnlySql,
  assertSqlMatchesSchema,
  buildTextToSqlMessages,
  DEFAULT_SQL_CHAT_MODEL,
  demoSqlMapper,
  executeReadOnlyQuery,
  formatColumnMeanings,
  formatSchemaCompact,
  formatSchemaForPrompt,
  inspectSchema,
  unknownTableInQuestion,
} from "./text-to-sql.js";

const SAMPLE_DB = path.resolve("samples/shoe-company/shoe-company.db");

function ensureSampleDb(): void {
  if (existsSync(SAMPLE_DB)) return;
  const result = spawnSync("npm", ["run", "seed:shoes"], {
    cwd: path.resolve("."),
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (result.status !== 0 || !existsSync(SAMPLE_DB)) {
    throw new Error(`Could not seed shoe-company.db: ${result.stderr || result.stdout}`);
  }
}

test("inspectSchema lists shoe-company tables and columns", () => {
  ensureSampleDb();
  const schema = inspectSchema(SAMPLE_DB);
  const names = schema.tables.map((t) => t.name).sort();
  assert.deepEqual(names, ["customers", "orders", "products", "stores"]);
  const stores = schema.tables.find((t) => t.name === "stores");
  assert.ok(stores);
  assert.ok(stores!.columns.some((c) => c.name === "name"));
  assert.ok(stores!.columns.some((c) => c.name === "city"));
});

test("assertReadOnlySql accepts SELECT and rejects writes", () => {
  assert.equal(assertReadOnlySql("SELECT COUNT(*) FROM stores"), "SELECT COUNT(*) FROM stores");
  assert.equal(
    assertReadOnlySql("  WITH x AS (SELECT 1 AS n) SELECT * FROM x;  "),
    "WITH x AS (SELECT 1 AS n) SELECT * FROM x",
  );
  assert.throws(() => assertReadOnlySql("DELETE FROM stores"), UserError);
  assert.throws(() => assertReadOnlySql("DROP TABLE stores"), UserError);
  assert.throws(() => assertReadOnlySql("SELECT 1; SELECT 2"), UserError);
  assert.throws(() => assertReadOnlySql("PRAGMA table_info(stores)"), UserError);
});

test("askWithSql runs a sample NL→SQL query with an injected generator", async () => {
  ensureSampleDb();
  const result = await askWithSql({
    dbPath: SAMPLE_DB,
    question: "How many stores are there?",
    generateSql: async () => "SELECT COUNT(*) AS store_count FROM stores",
  });
  assert.equal(result.sql, "SELECT COUNT(*) AS store_count FROM stores");
  assert.ok(result.columns.includes("store_count"));
  assert.equal(result.rows.length, 1);
  assert.equal(Number(result.rows[0]!.store_count) > 0, true);
  assert.match(String(result.answer), /Result:/);
});

test("demoSqlMapper covers common shoe-company questions", () => {
  ensureSampleDb();
  const schema = inspectSchema(SAMPLE_DB);
  assert.match(demoSqlMapper("How many stores are there?", schema), /COUNT\(\*\).*FROM stores/i);
  assert.match(demoSqlMapper("list all products", schema), /FROM products/i);
});

test("executeReadOnlyQuery returns rows for a simple select", () => {
  ensureSampleDb();
  const { columns, rows } = executeReadOnlyQuery(SAMPLE_DB, "SELECT id, name FROM stores ORDER BY id LIMIT 2");
  assert.deepEqual(columns, ["id", "name"]);
  assert.equal(rows.length, 2);
});

test("text-to-SQL default model is qwen2.5-coder and stays overridable", () => {
  assert.equal(DEFAULT_SQL_CHAT_MODEL, "qwen2.5-coder:7b");
});

test("system prompt includes PRAGMA column types for each table", () => {
  ensureSampleDb();
  const schema = inspectSchema(SAMPLE_DB);
  const customers = schema.tables.find((t) => t.name === "customers");
  assert.ok(customers);
  assert.ok(customers!.columns.some((c) => c.name === "id" && /integer/i.test(c.type)));
  assert.ok(customers!.columns.some((c) => c.name === "name" && /text/i.test(c.type)));
  assert.ok(customers!.columns.some((c) => c.name === "email" && /text/i.test(c.type)));

  const compact = formatSchemaCompact(schema);
  assert.match(compact, /customers\(id INTEGER, name TEXT, email TEXT/i);
  assert.match(compact, /stores\(id INTEGER, name TEXT, city TEXT, channel TEXT\)/i);
  assert.match(compact, /products\([^)]*price REAL/i);
  assert.match(compact, /orders\([^)]*discount REAL/i);

  const detailed = formatSchemaForPrompt(schema);
  assert.match(detailed, /Table stores:/);
  assert.match(detailed, /- city \(TEXT/i);
  assert.match(detailed, /- price \(REAL/i);

  const messages = buildTextToSqlMessages("How many stores are there?", schema);
  assert.equal(messages.length, 2);
  const system = messages[0]!.content;
  assert.match(system, /PRAGMA table_info/i);
  assert.match(system, /Schema \(name \+ types\):/);
  assert.match(system, /customers\(id INTEGER, name TEXT, email TEXT/i);
  assert.match(system, /stores\(id INTEGER,[^)]*city TEXT/i);
  assert.match(system, /Allowed tables:.*stores/i);
  assert.match(system, /Use ONLY the tables and columns listed/i);
  assert.match(formatColumnMeanings(schema), /orders\.discount:.*dollar amount/i);
  assert.match(system, /orders\.discount:.*NOT a 0–1 fraction/i);
  assert.match(system, /Never multiply by \(1 - discount\)/);
  assert.match(system, /quantity \* unit_price - discount/);
  assert.match(messages[1]!.content, /Live database schema detail/);
  assert.match(messages[1]!.content, /Table customers:/);
  assert.match(messages[1]!.content, /- name \(TEXT/i);
  assert.match(messages[1]!.content, /Question: How many stores are there\?/);
  assert.ok(messages[1]!.content.includes(schema.dbPath) || messages[1]!.content.includes("shoe-company"));
});

test("SQL against a non-existent table is refused safely", async () => {
  ensureSampleDb();
  const schema = inspectSchema(SAMPLE_DB);

  assert.equal(unknownTableInQuestion("How many invoices are there?", schema), "invoices");
  assert.equal(unknownTableInQuestion("How many stores are there?", schema), null);

  assert.throws(
    () => assertSqlMatchesSchema("SELECT * FROM invoices", schema),
    (err: unknown) => err instanceof UserError && /unknown table "invoices"/i.test(err.message),
  );
  assert.doesNotThrow(() => assertSqlMatchesSchema("SELECT COUNT(*) FROM stores", schema));

  assert.throws(
    () => demoSqlMapper("How many invoices are there?", schema),
    (err: unknown) => err instanceof UserError && /REFUSED:.*invoices/i.test(err.message),
  );

  await assert.rejects(
    () =>
      askWithSql({
        dbPath: SAMPLE_DB,
        question: "How many invoices are in the invoices table?",
        generateSql: async () => "SELECT COUNT(*) FROM invoices",
      }),
    (err: unknown) => err instanceof UserError && /unknown table "invoices"/i.test(err.message),
  );

  await assert.rejects(
    () =>
      askWithSql({
        dbPath: SAMPLE_DB,
        question: "Count rows in the employees table",
        generateSql: async () => "REFUSED: unknown table or column",
      }),
    (err: unknown) => err instanceof UserError && /REFUSED/i.test(err.message),
  );
});
