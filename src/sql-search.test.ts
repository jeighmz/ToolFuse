import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { saveWorkspace } from "./store.js";
import { parts } from "./test-fixtures.ts";
import { askActiveStructured, resolveActiveSqlSearch, runActiveStructured } from "./sql-search.js";
import type { Workspace } from "./types.js";

const shoeDb = fileURLToPath(new URL("../samples/shoe-company/shoe-company.db", import.meta.url));

function plan(providerId: string, fields: Record<string, string>): Workspace {
  return {
    version: 1,
    name: "Northside Dental",
    businessType: "retail",
    mode: "quick",
    createdAt: "2026-12-12T18:00:00.000Z",
    updatedAt: "2026-12-12T18:00:00.000Z",
    catalogVersion: 1,
    connectors: [{ providerId, status: "ready", fields, formatOk: true }],
    services: ["rag"],
  };
}

test("SQL search follows the saved SQLite source", async () => {
  const cwd = await mkdtemp(path.join(process.cwd(), ".test-tmp-sql-"));
  try {
    await saveWorkspace(cwd, plan("sqlite", { filePath: shoeDb }));
    const search = await resolveActiveSqlSearch(cwd);
    assert.equal(search.providerId, "sqlite");
    const result = await askActiveStructured({
      cwd,
      question: "list stores",
      generateSql: async () => "SELECT name FROM stores ORDER BY id LIMIT 1",
    });
    assert.equal(result.sql, "SELECT name FROM stores ORDER BY id LIMIT 1");
    assert.equal(result.rows.length, 1);
    const raw = await runActiveStructured({ cwd, sql: "SELECT COUNT(*) AS n FROM stores" });
    assert.ok(Number(raw.rows[0]?.n) > 0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("SQL search refuses a saved source that is not a SQL database", async () => {
  const cwd = await mkdtemp(path.join(process.cwd(), ".test-tmp-sql-"));
  try {
    await saveWorkspace(
      cwd,
      plan("mongodb", {
        connectionString: parts("mongodb", "://", "user", ":", "sec", "ret", "@", "localhost:27017/shop"),
      }),
    );
    await assert.rejects(
      () => askActiveStructured({ cwd, question: "how many orders" }),
      /MongoDB is saved/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("PostgreSQL search targets the saved host without echoing the password", async () => {
  const cwd = await mkdtemp(path.join(process.cwd(), ".test-tmp-sql-"));
  try {
    await saveWorkspace(
      cwd,
      plan("postgres", {
        connectionString: parts("postgres", "://", "app", ":", "super", "secret", "password", "@", "localhost:5432/shop"),
      }),
    );
    const search = await resolveActiveSqlSearch(cwd);
    assert.equal(search.providerId, "postgres");
    assert.equal(search.dialect, "postgres");
    assert.equal(search.target, "localhost:5432/shop");
    assert.equal(JSON.stringify(search).includes(parts("super", "secret", "password")), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
