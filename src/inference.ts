import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { UserError } from "./errors.js";
import { DEFAULT_CHAT_MODEL, OllamaClient, type ChatMessage } from "./rag-ollama.js";
import { containsSecretLike } from "./redact.js";
import { assertSafeCwd } from "./store.js";
import type { ModelProfile } from "./automation.js";

export const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
export const GROQ_FAST_MODEL = "llama-3.1-8b-instant";
export const FIREWORKS_CHAT_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
export const FIREWORKS_FRONTIER_MODEL = "accounts/fireworks/models/llama-v3p3-70b-instruct";

export type InferencePublic = {
  fast: boolean;
  frontier: boolean;
};

type InferenceFile = {
  version: 1;
  groqApiKey?: string;
  fireworksApiKey?: string;
};

export type CompletionResult = {
  text: string;
  summary: string;
  profileRequested: ModelProfile;
  profileUsed: ModelProfile;
  note: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

export function inferenceConfigPath(cwd: string): string {
  return path.join(cwd, ".tfai", "inference.json");
}

async function ensurePrivateDir(cwd: string): Promise<void> {
  assertSafeCwd(cwd);
  const dir = path.join(cwd, ".tfai");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

async function writeAtomic(file: string, contents: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, contents, { encoding: "utf8", mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, file);
    await chmod(file, 0o600);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

async function readInference(cwd: string): Promise<InferenceFile> {
  let raw: string;
  try {
    raw = await readFile(inferenceConfigPath(cwd), "utf8");
  } catch (err) {
    if (isEnoent(err)) return { version: 1 };
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed) || parsed.version !== 1) return { version: 1 };
    const file: InferenceFile = { version: 1 };
    if (typeof parsed.groqApiKey === "string" && parsed.groqApiKey.trim()) file.groqApiKey = parsed.groqApiKey.trim();
    if (typeof parsed.fireworksApiKey === "string" && parsed.fireworksApiKey.trim()) {
      file.fireworksApiKey = parsed.fireworksApiKey.trim();
    }
    return file;
  } catch {
    throw new UserError("Could not read .tfai/inference.json. Move that file aside and save the model keys again.");
  }
}

export function toPublicInference(file: InferenceFile): InferencePublic {
  return { fast: Boolean(file.groqApiKey), frontier: Boolean(file.fireworksApiKey) };
}

export async function inferencePublic(cwd: string): Promise<InferencePublic> {
  return toPublicInference(await readInference(cwd));
}

export async function saveInferenceKeys(
  cwd: string,
  body: unknown,
): Promise<InferencePublic> {
  if (!isRecord(body)) throw new UserError("Model key request is empty.");
  const current = await readInference(cwd);
  const next: InferenceFile = { version: 1, groqApiKey: current.groqApiKey, fireworksApiKey: current.fireworksApiKey };
  if (body.clearGroq === true) delete next.groqApiKey;
  if (body.clearFireworks === true) delete next.fireworksApiKey;
  if (typeof body.groqApiKey === "string" && body.groqApiKey.trim()) next.groqApiKey = body.groqApiKey.trim();
  if (typeof body.fireworksApiKey === "string" && body.fireworksApiKey.trim()) {
    next.fireworksApiKey = body.fireworksApiKey.trim();
  }
  await ensurePrivateDir(cwd);
  const stored: InferenceFile = { version: 1 };
  if (next.groqApiKey) stored.groqApiKey = next.groqApiKey;
  if (next.fireworksApiKey) stored.fireworksApiKey = next.fireworksApiKey;
  await writeAtomic(inferenceConfigPath(cwd), `${JSON.stringify(stored, null, 2)}\n`);
  return toPublicInference(stored);
}

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = /^(.{1,180}?[.!?])(?:\s|$)/.exec(clean);
  const sentence = match?.[1] ?? clean.slice(0, 180);
  return sentence.trim();
}

function safeProviderError(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (!message || containsSecretLike(message)) return "The model provider rejected the request.";
  return message.slice(0, 180);
}

type ProviderReply = { content: string };

async function postChat(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  body: Record<string, unknown>,
): Promise<ProviderReply> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new UserError(safeProviderError(err) || "The model provider did not answer.");
  }
  if (!response.ok) {
    await response.text().catch(() => "");
    throw new UserError(`The model provider rejected the request (${response.status}).`);
  }
  const parsed = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
  };
  const content = parsed.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    throw new UserError("The model provider returned an empty draft.");
  }
  return { content: content.trim() };
}

async function privateDraft(
  messages: ChatMessage[],
  fetchImpl: typeof fetch,
): Promise<{ text: string; note: string; ok: boolean }> {
  const client = new OllamaClient({ fetchImpl });
  try {
    const text = await client.chat(DEFAULT_CHAT_MODEL, messages);
    return { text, note: "Private model on this machine wrote the draft.", ok: true };
  } catch (err) {
    const message = err instanceof Error && !containsSecretLike(err.message) ? err.message : "Private model is not running.";
    return {
      text: "Draft placeholder: review the records, then send this yourself.",
      note: message,
      ok: false,
    };
  }
}

/**
 * Fast uses Groq. Frontier uses Fireworks and asks for a reasoning budget.
 * The returned summary is the decision line. Provider reasoning text is discarded.
 * Missing keys and failed calls fall back to the private Ollama model.
 */
export async function completeChat(options: {
  cwd: string;
  profile: ModelProfile;
  system: string;
  user: string;
  fetchImpl?: typeof fetch;
}): Promise<CompletionResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const profile = options.profile;
  const messages: ChatMessage[] = [
    { role: "system", content: options.system.slice(0, 2000) },
    { role: "user", content: options.user.slice(0, 4000) },
  ];
  const keys = await readInference(options.cwd);
  let fallbackNote = "";

  if (profile === "fast") {
    if (!keys.groqApiKey) {
      fallbackNote = "Fast was requested. No Groq key is on file, so this used Private.";
    } else {
      try {
        const reply = await postChat(fetchImpl, GROQ_CHAT_URL, keys.groqApiKey, {
          model: GROQ_FAST_MODEL,
          messages,
          temperature: 0.2,
          max_tokens: 400,
        });
        return {
          text: reply.content,
          summary: firstSentence(reply.content),
          profileRequested: "fast",
          profileUsed: "fast",
          note: "Fast model wrote the draft.",
        };
      } catch (err) {
        const why = err instanceof UserError ? err.message : "Groq did not answer.";
        fallbackNote = `Fast was requested. ${why} This used Private.`;
      }
    }
  }

  if (profile === "frontier") {
    if (!keys.fireworksApiKey) {
      fallbackNote = "Frontier was requested. No Fireworks key is on file, so this used Private.";
    } else {
      try {
        const reply = await postChat(fetchImpl, FIREWORKS_CHAT_URL, keys.fireworksApiKey, {
          model: FIREWORKS_FRONTIER_MODEL,
          messages,
          temperature: 0.2,
          max_tokens: 700,
          reasoning_effort: "medium",
        });
        return {
          text: reply.content,
          summary: firstSentence(reply.content),
          profileRequested: "frontier",
          profileUsed: "frontier",
          note: "Frontier model wrote the draft. The reasoning stayed on the provider; this line is the decision.",
        };
      } catch (err) {
        const why = err instanceof UserError ? err.message : "Fireworks did not answer.";
        fallbackNote = `Frontier was requested. ${why} This used Private.`;
      }
    }
  }

  const draft = await privateDraft(messages, fetchImpl);
  const note = fallbackNote
    ? draft.ok
      ? fallbackNote
      : `${fallbackNote} ${draft.note}`
    : draft.note;
  return {
    text: draft.text,
    summary: firstSentence(draft.text),
    profileRequested: profile,
    profileUsed: "private",
    note,
  };
}
