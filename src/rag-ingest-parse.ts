import { inflateSync } from "node:zlib";
import { UserError } from "./errors.js";
import { markdownFromPdfContent } from "./rag-pdf-layout.js";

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

function textFormat(ext: string, contentType: string): string {
  if (TEXT_EXTENSIONS.has(ext)) return ext.slice(1);
  const mediaType = contentType.split(";", 1)[0]!.trim();
  if (mediaType.endsWith("/json") || mediaType.endsWith("+json")) return "json";
  if (mediaType === "text/csv") return "csv";
  if (mediaType === "text/markdown" || mediaType === "text/x-markdown") return "md";
  return "text";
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
 * PDF → Markdown. FlateDecode streams are inflated, glyph kerning is joined
 * back into words, and lines become headings, paragraphs, and lists.
 * Image-only or encrypted PDFs fail with a clear error. OCR is not run.
 */
export function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  if (!raw.startsWith("%PDF")) {
    throw new UserError("That file does not look like a PDF.");
  }
  if (/\/Encrypt\b/.test(raw)) {
    throw new UserError("That PDF is encrypted. Export an unlocked copy and try again.");
  }

  const sources = pdfTextSources(buffer);
  const content = sources.slice(1);
  const markdown = markdownFromPdfContent(content.length > 0 ? content : sources).trim();
  if (markdown.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").trim().length < 8) {
    throw new UserError(
      "This PDF has no extractable text. It may be a scan. OCR is not available; convert it to Markdown or plain text first.",
    );
  }
  return markdown;
}

/**
 * Uncompressed PDF text, plus each inflated FlateDecode content stream.
 * Every stream payload is blanked first so zlib, JPEG, and font bytes cannot
 * match Tj/TJ by accident. Image, object-stream, and embedded-font streams
 * are not searched for text.
 */
function pdfTextSources(buffer: Buffer): string[] {
  const masked = Buffer.from(buffer);
  const decodedText: string[] = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const idx = buffer.indexOf("stream", cursor);
    if (idx < 0) break;
    const prev = idx > 0 ? buffer[idx - 1] : 0;
    const boundary = prev === 0x0a || prev === 0x0d || prev === 0x20 || prev === 0x3e;
    if (!boundary) {
      cursor = idx + 6;
      continue;
    }
    let dataStart = idx + "stream".length;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
    else {
      cursor = idx + 6;
      continue;
    }

    const prevEnd = buffer.lastIndexOf("endstream", idx);
    const objectHeader = buffer.toString("latin1", prevEnd >= 0 ? prevEnd : Math.max(0, idx - 1500), idx);
    const flate = objectHeader.includes("/FlateDecode");
    const skipText =
      /\/Subtype\s*\/Image\b/.test(objectHeader) ||
      /\/Type\s*\/ObjStm\b/.test(objectHeader) ||
      /\/Length1\b/.test(objectHeader) ||
      /\/FontFile\d?\b/.test(objectHeader);
    const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(objectHeader);
    const end = buffer.indexOf("endstream", dataStart);
    let next = dataStart;
    const candidates: Array<{ start: number; end: number }> = [];
    if (lengthMatch) {
      const len = Number(lengthMatch[1]);
      if (Number.isFinite(len) && len >= 0 && dataStart + len <= buffer.length) {
        candidates.push({ start: dataStart, end: dataStart + len });
        next = dataStart + len;
      }
    }
    if (end >= 0) {
      let endData = end;
      if (buffer[endData - 1] === 0x0a) endData -= 1;
      if (endData > dataStart && buffer[endData - 1] === 0x0d) endData -= 1;
      if (!candidates.some((candidate) => candidate.end - candidate.start === endData - dataStart)) {
        candidates.push({ start: dataStart, end: endData });
      }
      if (next === dataStart) next = end + "endstream".length;
    }
    if (next <= cursor) {
      cursor = idx + 6;
      continue;
    }
    cursor = Math.max(next, end >= 0 ? end + "endstream".length : next);
    const blank = candidates[0];
    if (blank) masked.fill(0x20, blank.start, blank.end);
    if (skipText) continue;

    if (flate) {
      for (const candidate of candidates) {
        const data = buffer.subarray(candidate.start, candidate.end);
        if (!data.length) continue;
        try {
          const inflated = inflateSync(data);
          if (hasPdfShowOperators(inflated)) decodedText.push(inflated.toString("latin1"));
          break;
        } catch {
          // Try the endstream slice when /Length pointed at the wrong bytes.
        }
      }
      continue;
    }

    const rawPayload = blank ? buffer.subarray(blank.start, blank.end) : Buffer.alloc(0);
    if (hasPdfShowOperators(rawPayload)) decodedText.push(rawPayload.toString("latin1"));
  }
  return [masked.toString("latin1"), ...decodedText];
}

function hasPdfShowOperators(buffer: Buffer): boolean {
  return (
    buffer.includes(Buffer.from(")Tj")) ||
    buffer.includes(Buffer.from(") Tj")) ||
    buffer.includes(Buffer.from("]TJ")) ||
    buffer.includes(Buffer.from("] TJ"))
  );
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
    return { source, text, format: textFormat(ext, contentType) };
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
