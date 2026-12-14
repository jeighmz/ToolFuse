import { UserError } from "./errors.js";

export type ParsedDocument = {
  source: string;
  text: string;
  format: string;
};

const TEXT_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".text", ".csv", ".json", ".html", ".htm"]);

export function extensionOf(name: string): string {
  const base = name.split("?")[0]?.split("#")[0] ?? name;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "";
  return base.slice(dot).toLowerCase();
}

/** Strip simple HTML to readable text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Best-effort text extraction for simple text-bearing PDFs (no external PDF SDK).
 * Image-only or encrypted PDFs fail with a clear error.
 */
export function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  if (!raw.startsWith("%PDF")) {
    throw new UserError("That file does not look like a PDF.");
  }
  if (/\/Encrypt\b/.test(raw)) {
    throw new UserError("That PDF is encrypted. Export an unlocked copy and try again.");
  }

  const chunks: string[] = [];
  const parenRegex = /\((?:\\.|[^\\)])*\)/g;
  const tjRegex = /\[(.*?)\]\s*TJ/gs;
  const simpleTj = /\((?:\\.|[^\\)])*\)\s*Tj/g;

  for (const match of raw.matchAll(simpleTj)) {
    const inner = match[0].replace(/\s*Tj$/, "");
    chunks.push(decodePdfString(inner));
  }
  for (const match of raw.matchAll(tjRegex)) {
    const body = match[1] ?? "";
    for (const piece of body.matchAll(parenRegex)) {
      chunks.push(decodePdfString(piece[0]));
    }
  }

  const text = chunks.join(" ").replace(/\s+/g, " ").trim();
  if (text.length < 8) {
    throw new UserError(
      "Could not extract text from that PDF. Use a text-based PDF, or convert it to .md / .txt first.",
    );
  }
  return text;
}

function decodePdfString(token: string): string {
  let s = token;
  if (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1);
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\")
    .replace(/\\(\d{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

export function parseDocumentBytes(
  source: string,
  bytes: Buffer,
  options: { contentType?: string; fileName?: string } = {},
): ParsedDocument {
  const name = options.fileName ?? source;
  const ext = extensionOf(name);
  const contentType = (options.contentType ?? "").toLowerCase();

  if (ext === ".pdf" || contentType.includes("pdf")) {
    return { source, text: extractPdfText(bytes), format: "pdf" };
  }

  if (
    TEXT_EXTENSIONS.has(ext) ||
    contentType.startsWith("text/") ||
    contentType.includes("json") ||
    contentType.includes("html") ||
    contentType.includes("markdown")
  ) {
    let text = bytes.toString("utf8");
    if (ext === ".html" || ext === ".htm" || contentType.includes("html")) {
      text = htmlToText(text);
      return { source, text, format: "html" };
    }
    text = text.replace(/^\uFEFF/, "").trim();
    if (!text) throw new UserError(`No usable text found in ${name}.`);
    return { source, text, format: ext.replace(".", "") || "text" };
  }

  // Sniff PDF magic if extension missing
  if (bytes.subarray(0, 4).toString("latin1") === "%PDF") {
    return { source, text: extractPdfText(bytes), format: "pdf" };
  }

  throw new UserError(
    `Unsupported document type for ${name}. Use PDF, Markdown, plain text, HTML, CSV, or JSON.`,
  );
}

export async function fetchDocumentFromUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ParsedDocument> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UserError("That URL is not valid.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UserError("Document URLs must start with http:// or https://.");
  }

  let res: Response;
  try {
    res = await fetchImpl(parsed.toString(), {
      method: "GET",
      headers: { accept: "application/pdf,text/*,application/json,*/*" },
      redirect: "follow",
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "network error";
    throw new UserError(`Could not fetch that URL (${detail}).`);
  }
  if (!res.ok) {
    throw new UserError(`Fetching that URL failed (${res.status}).`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const contentType = res.headers.get("content-type") ?? "";
  const pathName = parsed.pathname || "document";
  return parseDocumentBytes(url, buf, { contentType, fileName: pathName });
}
