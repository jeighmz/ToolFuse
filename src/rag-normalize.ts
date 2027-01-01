import type { ParsedDocument } from "./rag-ingest-parse.js";

export type DocElement =
  | { kind: "heading"; level: number; text: string; page?: number }
  | { kind: "paragraph"; text: string; page?: number }
  | { kind: "list_item"; text: string; page?: number }
  | { kind: "record"; text: string; page?: number }
  | { kind: "code"; text: string; page?: number };

export type FormatStrategy = {
  format: string;
  normalizeInto: string;
  chunking: string;
  embedding: string;
  concern: string;
};

export type NormalizedDocument = {
  source: string;
  format: string;
  title?: string;
  elements: DocElement[];
  /** Flattened extracted text before structure-aware chunking (left pane). */
  extractedText: string;
  strategy: FormatStrategy;
};

const STRATEGIES: Record<string, Omit<FormatStrategy, "format">> = {
  txt: {
    normalizeInto: "plain text",
    chunking: "sentence / paragraph with overlap",
    embedding: "text embedding of the chunk body",
    concern: "few structural cues",
  },
  text: {
    normalizeInto: "plain text",
    chunking: "sentence / paragraph with overlap",
    embedding: "text embedding of the chunk body",
    concern: "few structural cues",
  },
  md: {
    normalizeInto: "text + headings",
    chunking: "heading → paragraph → token",
    embedding: "text embedding with heading path prepended",
    concern: "preserve hierarchy",
  },
  markdown: {
    normalizeInto: "text + headings",
    chunking: "heading → paragraph → token",
    embedding: "text embedding with heading path prepended",
    concern: "preserve hierarchy",
  },
  html: {
    normalizeInto: "cleaned DOM / article text",
    chunking: "section / DOM-aware",
    embedding: "text embedding with heading path prepended",
    concern: "nav / footer noise",
  },
  htm: {
    normalizeInto: "cleaned DOM / article text",
    chunking: "section / DOM-aware",
    embedding: "text embedding with heading path prepended",
    concern: "nav / footer noise",
  },
  pdf: {
    normalizeInto: "Markdown (headings, paragraphs, lists)",
    chunking: "section, then sentences (~300 words, 1 sentence overlap)",
    embedding: "text embedding with document title and section prepended",
    concern: "recover words and structure before embedding",
  },
  csv: {
    normalizeInto: "rows / records as prose",
    chunking: "row or small row groups",
    embedding: "text representation of each record",
    concern: "schema / context for each field",
  },
  json: {
    normalizeInto: "semantic objects / fields",
    chunking: "object-level units",
    embedding: "serialized field prose (ids stay metadata)",
    concern: "irrelevant or identifier fields",
  },
};

function strategyFor(format: string): FormatStrategy {
  const key = format.toLowerCase();
  const base = STRATEGIES[key] ?? STRATEGIES.txt!;
  return { format: key, ...base };
}

/** Prefer article/main content; drop obvious chrome. */
export function cleanHtmlDocument(html: string): string {
  let body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ");
  const article = body.match(/<article[\s\S]*?<\/article>/i)?.[0];
  const main = body.match(/<main[\s\S]*?<\/main>/i)?.[0];
  body = article ?? main ?? body;
  return body;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function pushParagraph(elements: DocElement[], text: string): void {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed) elements.push({ kind: "paragraph", text: trimmed });
}

function parseMarkdownElements(text: string): DocElement[] {
  const elements: DocElement[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];

  const flushPara = () => {
    if (para.length === 0) return;
    pushParagraph(elements, para.join(" "));
    para = [];
  };

  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flushPara();
      elements.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() });
      continue;
    }
    const list = /^\s*[-*+]\s+(.+)$/.exec(line) || /^\s*\d+\.\s+(.+)$/.exec(line);
    if (list) {
      flushPara();
      elements.push({ kind: "list_item", text: list[1]!.trim() });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    para.push(line.trim());
  }
  flushPara();
  return elements;
}

function parseHtmlElements(html: string): DocElement[] {
  const cleaned = cleanHtmlDocument(html);
  const elements: DocElement[] = [];
  const tagRegex = /<(h[1-6]|p|li|div|section|article)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  let found = false;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    found = true;
    const tag = match[1]!.toLowerCase();
    const inner = decodeEntities(match[3]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    if (!inner) continue;
    if (/^h[1-6]$/.test(tag)) {
      elements.push({ kind: "heading", level: Number(tag.slice(1)), text: inner });
    } else if (tag === "li") {
      elements.push({ kind: "list_item", text: inner });
    } else {
      pushParagraph(elements, inner);
    }
  }
  if (!found) {
    const plain = decodeEntities(cleaned.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    if (plain) elements.push({ kind: "paragraph", text: plain });
  }
  return elements;
}

function parseCsvElements(text: string): DocElement[] {
  const rows = splitCsvRows(text.replace(/\r\n?/g, "\n").trim());
  let headers: string[] | undefined;
  const elements: DocElement[] = [];
  let hasDataRows = false;
  for (const values of rows) {
    if (!headers) {
      headers = values;
      continue;
    }
    hasDataRows = true;
    const parts: string[] = [];
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c]?.trim() || `column_${c + 1}`;
      const value = (values[c] ?? "").trim();
      if (!value) continue;
      parts.push(`${key}: ${value}`);
    }
    if (parts.length > 0) {
      elements.push({ kind: "record", text: parts.join(". ") + "." });
    }
  }
  if (headers && !hasDataRows) {
    elements.push({ kind: "paragraph", text: text.trim() });
  }
  return elements;
}

function* splitCsvRows(text: string): Generator<string[]> {
  let row: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === "," || ch === "\n")) {
      row.push(cur);
      cur = "";
      if (ch === "\n") {
        if (row.length > 1 || row[0]?.trim()) yield row;
        row = [];
      }
      continue;
    }
    cur += ch;
  }
  row.push(cur);
  if (row.length > 1 || row[0]?.trim()) yield row;
}

const ID_LIKE = /^(id|uuid|guid|tenant_id|clinic_id|patient_id|_id|created_at|updated_at|timestamp)$/i;

function serializeJsonValue(value: unknown, path: string[] = []): DocElement[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    const key = path[path.length - 1] ?? "value";
    if (ID_LIKE.test(key)) return [];
    return [{ kind: "record", text: `${path.join(" › ") || "value"}: ${String(value)}` }];
  }
  if (Array.isArray(value)) {
    const out: DocElement[] = [];
    value.forEach((item, index) => {
      out.push(...serializeJsonValue(item, [...path, String(index + 1)]));
    });
    return out;
  }
  if (typeof value === "object") {
    const out: DocElement[] = [];
    const record = value as Record<string, unknown>;
    const prose: string[] = [];
    for (const [key, child] of Object.entries(record)) {
      if (ID_LIKE.test(key)) continue;
      if (child !== null && typeof child === "object") {
        out.push(...serializeJsonValue(child, [...path, key]));
      } else if (child !== null && child !== undefined && String(child).trim()) {
        prose.push(`${key}: ${String(child)}`);
      }
    }
    if (prose.length > 0) {
      const label = path.length > 0 ? `${path.join(" › ")}\n` : "";
      out.unshift({ kind: "record", text: `${label}${prose.join(". ")}.` });
    }
    return out;
  }
  return [];
}

function parseJsonElements(text: string): DocElement[] {
  try {
    const data = JSON.parse(text) as unknown;
    const elements = serializeJsonValue(data);
    if (elements.length > 0) return elements;
  } catch {
    // fall through to plain text
  }
  return parsePlainElements(text);
}

/** PDF markdown includes `<!-- page:N -->` markers from the layout parser. */
export function parsePdfMarkdown(text: string): DocElement[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let page = 1;
  let buf: string[] = [];
  const elements: DocElement[] = [];

  const flush = () => {
    const parsed = parseMarkdownElements(buf.join("\n"));
    for (const el of parsed) elements.push({ ...el, page });
    buf = [];
  };

  for (const line of lines) {
    const marker = /^<!--\s*page:(\d+)\s*-->$/.exec(line.trim());
    if (marker) {
      flush();
      page = Number(marker[1]);
      continue;
    }
    if (line.trim() === "[paragraph]" || line.trim() === "[list]") continue;
    buf.push(line);
  }
  flush();
  return elements;
}

export function pdfStructureView(elements: DocElement[]): string {
  const lines: string[] = [];
  let lastPage = 0;
  let listOpen = false;
  for (const el of elements) {
    if (el.page && el.page !== lastPage) {
      listOpen = false;
      lines.push(`[page ${el.page}]`);
      lastPage = el.page;
    }
    if (el.kind === "heading") {
      listOpen = false;
      lines.push(`${"#".repeat(el.level)} ${el.text}`);
      continue;
    }
    if (el.kind === "list_item") {
      if (!listOpen) {
        lines.push("[list]");
        listOpen = true;
      }
      lines.push(`- ${el.text}`);
      continue;
    }
    listOpen = false;
    if (el.kind === "paragraph") {
      lines.push("[paragraph]");
      lines.push(el.text);
    }
  }
  return lines.join("\n\n").trim();
}

function parsePlainElements(text: string): DocElement[] {
  const elements: DocElement[] = [];
  for (const block of text.replace(/\r\n/g, "\n").split(/\n{2,}/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const lines = trimmed.split("\n");
    if (lines.every((line) => /^\s*[-*+]|\s*\d+\./.test(line))) {
      for (const line of lines) {
        const item = line.replace(/^\s*[-*+]\s+/, "").replace(/^\s*\d+\.\s+/, "").trim();
        if (item) elements.push({ kind: "list_item", text: item });
      }
    } else {
      pushParagraph(elements, trimmed.replace(/\n/g, " "));
    }
  }
  return elements;
}

function elementsToExtractedText(elements: DocElement[]): string {
  const lines: string[] = [];
  for (const el of elements) {
    if (el.kind === "heading") lines.push(`${"#".repeat(el.level)} ${el.text}`);
    else if (el.kind === "list_item") lines.push(`- ${el.text}`);
    else lines.push(el.text);
  }
  return lines.join("\n\n").trim();
}

export function normalizeParsedDocument(doc: ParsedDocument, rawBytes?: Buffer): NormalizedDocument {
  const format = doc.format.toLowerCase();
  let elements: DocElement[];

  if (format === "pdf") {
    elements = parsePdfMarkdown(doc.text);
  } else if (format === "md" || format === "markdown") {
    elements = parseMarkdownElements(doc.text);
  } else if (format === "html" || format === "htm") {
    const raw = rawBytes ? rawBytes.toString("utf8") : doc.text;
    elements = parseHtmlElements(raw.includes("<") ? raw : `<p>${doc.text}</p>`);
  } else if (format === "csv") {
    elements = parseCsvElements(doc.text);
  } else if (format === "json") {
    elements = parseJsonElements(doc.text);
  } else {
    elements = parsePlainElements(doc.text);
  }

  if (elements.length === 0 && doc.text.trim()) {
    elements = [{ kind: "paragraph", text: doc.text.trim() }];
  }

  const title = elements.find((el) => el.kind === "heading")?.text;
  const extractedText =
    format === "pdf"
      ? pdfStructureView(elements) || doc.text.trim()
      : elementsToExtractedText(elements) || doc.text.trim();

  return {
    source: doc.source,
    format,
    title,
    elements,
    extractedText,
    strategy: strategyFor(format),
  };
}
