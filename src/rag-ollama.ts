import { UserError } from "./errors.js";

export const DEFAULT_CHAT_MODEL = "llama3.2:3b";
export const DEFAULT_EMBED_MODEL = "nomic-embed-text";
export const DEFAULT_OLLAMA_BASE = "http://127.0.0.1:11434";

export type OllamaClientOptions = {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
};

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/**
 * Minimal Ollama HTTP client (local only). No cloud providers.
 *
 * Why Ollama: one install gives chat + embeddings over localhost, quantized
 * GGUF models by default, and a simple pull/start story for demos on an edge box.
 */
export class OllamaClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OllamaClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_OLLAMA_BASE).replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async ping(): Promise<void> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/tags`, { method: "GET" });
      if (!res.ok) {
        throw new UserError(
          `Ollama answered with HTTP ${res.status}. Start it with \`ollama serve\`, then pull the models (see samples/rag/README.md).`,
        );
      }
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError(
        "Ollama is not running at http://127.0.0.1:11434. Install it from https://ollama.com, run `ollama serve`, then `ollama pull llama3.2:3b` and `ollama pull nomic-embed-text`.",
      );
    }
  }

  async ensureModels(models: string[]): Promise<void> {
    await this.ping();
    const installed = await this.listModels();
    const missing = models.filter((name) => !modelInstalled(installed, name));
    if (missing.length === 0) return;
    const list = missing.map((m) => `ollama pull ${m}`).join(" && ");
    throw new UserError(
      `Ollama is running, but these models are missing: ${missing.join(", ")}. Run: ${list}`,
    );
  }

  async listModels(): Promise<string[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/tags`);
    if (!res.ok) {
      throw new UserError(`Could not list Ollama models (HTTP ${res.status}). Is Ollama running?`);
    }
    const body = (await res.json()) as { models?: Array<{ name?: string }> };
    return (body.models ?? [])
      .map((m) => m.name)
      .filter((name): name is string => typeof name === "string" && name.length > 0);
  }

  async embed(model: string, text: string): Promise<number[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: text }),
    });
    if (!res.ok) {
      const detail = await safeBody(res);
      throw new UserError(
        `Could not index text with ${model} (HTTP ${res.status}). ${detail} Try \`ollama pull ${model}\`.`,
      );
    }
    const body = (await res.json()) as { embedding?: number[] };
    if (!Array.isArray(body.embedding) || body.embedding.length === 0) {
      throw new UserError(`Ollama returned an empty search vector for ${model}. Try pulling the model again.`);
    }
    return body.embedding;
  }

  async chat(model: string, messages: ChatMessage[]): Promise<string> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, messages, stream: false }),
    });
    if (!res.ok) {
      const detail = await safeBody(res);
      throw new UserError(
        `Could not get an answer from ${model} (HTTP ${res.status}). ${detail} Try \`ollama pull ${model}\`.`,
      );
    }
    const body = (await res.json()) as { message?: { content?: string } };
    const content = body.message?.content?.trim();
    if (!content) throw new UserError("Ollama returned an empty answer. Try again.");
    return content;
  }
}

function modelInstalled(installed: string[], want: string): boolean {
  const target = want.toLowerCase();
  return installed.some((name) => {
    const n = name.toLowerCase();
    return n === target || n.startsWith(`${target}:`) || n === `${target}:latest`;
  });
}

async function safeBody(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim();
    return text ? text.slice(0, 200) : "";
  } catch {
    return "";
  }
}
