import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  completeChat,
  FIREWORKS_CHAT_URL,
  FIREWORKS_FRONTIER_MODEL,
  GROQ_CHAT_URL,
  GROQ_FAST_MODEL,
  inferenceConfigPath,
  inferencePublic,
  saveInferenceKeys,
} from "./inference.js";
import { parts } from "./test-fixtures.ts";

async function tempProject(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "tfai-infer-"));
}

test("model keys stay on disk and out of the public status", async () => {
  const cwd = await tempProject();
  const groq = parts("gsk_", "test_", "groqkeyvalue");
  const fireworks = parts("fw_", "test_", "fireworkskey");
  try {
    const empty = await inferencePublic(cwd);
    assert.deepEqual(empty, { fast: false, frontier: false });
    const saved = await saveInferenceKeys(cwd, { groqApiKey: groq, fireworksApiKey: fireworks });
    assert.deepEqual(saved, { fast: true, frontier: true });
    assert.equal(JSON.stringify(saved).includes(groq), false);
    const info = await stat(inferenceConfigPath(cwd));
    assert.equal(info.mode & 0o777, 0o600);
    const raw = await readFile(inferenceConfigPath(cwd), "utf8");
    assert.equal(raw.includes(groq), true);
    const cleared = await saveInferenceKeys(cwd, { clearGroq: true });
    assert.deepEqual(cleared, { fast: false, frontier: true });
    const after = await readFile(inferenceConfigPath(cwd), "utf8");
    assert.equal(after.includes(groq), false);
    assert.equal(after.includes(fireworks), true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("fast falls back to private when Groq is not configured", async () => {
  const cwd = await tempProject();
  const urls: string[] = [];
  try {
    const result = await completeChat({
      cwd,
      profile: "fast",
      system: "Draft one sentence.",
      user: "Customer asked for Tuesday.",
      fetchImpl: async (input) => {
        const url = String(input);
        urls.push(url);
        assert.equal(url.includes("groq"), false);
        return new Response(JSON.stringify({ message: { content: "Tuesday is open." } }), { status: 200 });
      },
    });
    assert.equal(result.profileRequested, "fast");
    assert.equal(result.profileUsed, "private");
    assert.equal(result.note, "Fast was requested. No Groq key is on file, so this used Private.");
    assert.match(result.text, /Tuesday is open/);
    assert.equal(urls.some((url) => url.includes("/api/chat")), true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("fast calls Groq and frontier calls Fireworks with a reasoning budget", async () => {
  const cwd = await tempProject();
  const groq = parts("gsk_", "test_", "groqkeyvalue");
  const fireworks = parts("fw_", "test_", "fireworkskey");
  try {
    await saveInferenceKeys(cwd, { groqApiKey: groq, fireworksApiKey: fireworks });
    const fast = await completeChat({
      cwd,
      profile: "fast",
      system: "Draft one sentence.",
      user: "Need a time.",
      fetchImpl: async (input, init) => {
        assert.equal(String(input), GROQ_CHAT_URL);
        const body = JSON.parse(String(init?.body)) as { model?: string };
        assert.equal(body.model, GROQ_FAST_MODEL);
        assert.equal(JSON.stringify(init?.headers).includes(groq), true);
        return new Response(JSON.stringify({ choices: [{ message: { content: "See you Tuesday." } }] }), { status: 200 });
      },
    });
    assert.equal(fast.profileUsed, "fast");
    assert.equal(fast.text, "See you Tuesday.");
    assert.equal(JSON.stringify(fast).includes(groq), false);

    const frontier = await completeChat({
      cwd,
      profile: "frontier",
      system: "Judge the exception.",
      user: "Refund?",
      fetchImpl: async (input, init) => {
        assert.equal(String(input), FIREWORKS_CHAT_URL);
        const body = JSON.parse(String(init?.body)) as { model?: string; reasoning_effort?: string };
        assert.equal(body.model, FIREWORKS_FRONTIER_MODEL);
        assert.equal(body.reasoning_effort, "medium");
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Approve a store credit.", reasoning_content: "HIDDEN CHAIN OF THOUGHT" } }],
          }),
          { status: 200 },
        );
      },
    });
    assert.equal(frontier.profileUsed, "frontier");
    assert.equal(frontier.text, "Approve a store credit.");
    assert.match(frontier.note, /reasoning stayed on the provider/);
    assert.equal(JSON.stringify(frontier).includes("HIDDEN CHAIN OF THOUGHT"), false);
    assert.equal(JSON.stringify(frontier).includes(fireworks), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a missing frontier key says so and uses private", async () => {
  const cwd = await tempProject();
  try {
    const result = await completeChat({
      cwd,
      profile: "frontier",
      system: "Draft.",
      user: "Hello",
      fetchImpl: async () => new Response(JSON.stringify({ message: { content: "Local draft." } }), { status: 200 }),
    });
    assert.equal(result.profileUsed, "private");
    assert.equal(result.note, "Frontier was requested. No Fireworks key is on file, so this used Private.");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
