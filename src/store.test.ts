import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ensureGitignore, loadWorkspace, nextGitignore, saveWorkspace } from "./store.js";
import { parts } from "./test-fixtures.ts";
import type { Workspace } from "./types.js";

const workspace: Workspace = {
  version: 1,
  name: "Northside Dental",
  businessType: "local-service",
  mode: "quick",
  createdAt: "2026-12-02T15:00:00.000Z",
  updatedAt: "2026-12-02T15:00:00.000Z",
  catalogVersion: 1,
  connectors: [
    {
      providerId: "stripe",
      status: "ready",
      fields: { secretKey: parts("rk_", "live_", "storedexample123456") },
      formatOk: true,
    },
  ],
  services: ["rag"],
};

test("nextGitignore adds one .tfai entry and then stops", () => {
  assert.equal(nextGitignore(""), ".tfai/\n");
  assert.equal(nextGitignore("node_modules/"), "node_modules/\n.tfai/\n");
  assert.equal(nextGitignore("node_modules/\n"), "node_modules/\n.tfai/\n");
  assert.equal(nextGitignore("node_modules/\n.tfai/\n"), null);
  assert.equal(nextGitignore("/.tfai/\n"), null);
});

test("workspace file is private and round-trips", async () => {
  const cwd = await mkdtemp(path.join(process.cwd(), ".test-tmp-"));
  try {
    await saveWorkspace(cwd, workspace);
    const file = path.join(cwd, ".tfai", "workspace.json");
    const info = await stat(file);
    const dir = await stat(path.join(cwd, ".tfai"));
    assert.equal(info.mode & 0o777, 0o600);
    assert.equal(dir.mode & 0o777, 0o700);
    const loaded = await loadWorkspace(cwd);
    assert.equal(loaded?.connectors[0]?.fields.secretKey, parts("rk_", "live_", "storedexample123456"));
    const first = await ensureGitignore(cwd);
    const second = await ensureGitignore(cwd);
    assert.equal(second, false);
    if (first) {
      const body = await readFile(path.join(cwd, ".gitignore"), "utf8");
      assert.match(body, /\.tfai\/\n/);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("refuses to write a workspace in the home directory", async () => {
  await assert.rejects(() => saveWorkspace(homedir(), workspace), /home directory/);
});
