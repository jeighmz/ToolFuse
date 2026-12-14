import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { UserError } from "./errors.js";
import { serveAndOpenHtml } from "./open.js";
import { runRawSql } from "./raw-sql.js";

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

test("runRawSql executes a SELECT against the sample database", async () => {
  ensureSampleDb();
  const result = await runRawSql({
    dbPath: SAMPLE_DB,
    sql: "SELECT id, name FROM stores ORDER BY id LIMIT 2",
  });
  assert.equal(result.sql, "SELECT id, name FROM stores ORDER BY id LIMIT 2");
  assert.deepEqual(result.columns, ["id", "name"]);
  assert.equal(result.rows.length, 2);
});

test("runRawSql read-only guard rejects writes", async () => {
  ensureSampleDb();
  await assert.rejects(
    () => runRawSql({ dbPath: SAMPLE_DB, sql: "DELETE FROM stores" }),
    (err: unknown) => err instanceof UserError && /Only SELECT|Refusing unsafe|DELETE/i.test(err.message),
  );
  await assert.rejects(
    () => runRawSql({ dbPath: SAMPLE_DB, sql: "DROP TABLE stores" }),
    UserError,
  );
});

test("runRawSql surfaces SQLite errors", async () => {
  ensureSampleDb();
  await assert.rejects(
    () => runRawSql({ dbPath: SAMPLE_DB, sql: "SELECT * FROM not_a_real_table" }),
    (err: unknown) => err instanceof UserError && /SQL failed|no such table/i.test(err.message),
  );
});

test("POST /api/sql/raw executes SELECT and rejects writes via the dashboard server", async () => {
  ensureSampleDb();
  const { url, close } = await serveAndOpenHtml("<html></html>", {
    openBrowser: false,
    onSqlRaw: async (sql) => runRawSql({ dbPath: SAMPLE_DB, sql }),
  });
  try {
    const ok = await fetch(`${url}api/sql/raw`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sql: "SELECT COUNT(*) AS n FROM stores" }),
    });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { columns: string[]; rows: Array<{ n: number }> };
    assert.ok(body.columns.includes("n"));
    assert.equal(Number(body.rows[0]!.n) > 0, true);

    const bad = await fetch(`${url}api/sql/raw`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sql: "DELETE FROM stores" }),
    });
    assert.equal(bad.status, 500);
    const errBody = (await bad.json()) as { error: string };
    assert.match(errBody.error, /SELECT|unsafe|DELETE/i);

    const sqliteErr = await fetch(`${url}api/sql/raw`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sql: "SELECT nope FROM stores" }),
    });
    assert.equal(sqliteErr.status, 500);
    const sqliteBody = (await sqliteErr.json()) as { error: string };
    assert.match(sqliteBody.error, /SQL failed|no such column/i);
  } finally {
    await close();
  }
});
