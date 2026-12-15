/**
 * Turn PDF content streams into Markdown.
 * TJ numbers are glyph kerning, not word separators. Literal spaces inside
 * the strings are kept; only a large negative adjustment inserts a space
 * when the strings themselves do not already contain one.
 */

export type PdfTextRun = {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  page: number;
};

type Operand =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "name"; value: string }
  | { kind: "arr"; value: Operand[] };

const WORD_GAP = -150;

export function markdownFromPdfContent(streams: string[]): string {
  // A text-showing operator can be split across consecutive content streams.
  const runs = runsFromStreams([streams.filter(Boolean).join("\n")]);
  return markdownFromRuns(runs);
}

export function runsFromStreams(streams: string[]): PdfTextRun[] {
  const runs: PdfTextRun[] = [];
  let page = 1;
  let lastY = Number.POSITIVE_INFINITY;
  for (const stream of streams) {
    for (const run of runsFromContent(stream)) {
      if (Number.isFinite(lastY) && run.y > lastY + 180) page += 1;
      runs.push({ ...run, page });
      lastY = run.y;
    }
  }
  return runs;
}

export function markdownFromRuns(runs: PdfTextRun[]): string {
  if (runs.length === 0) return "";
  const pages = new Map<number, PdfTextRun[]>();
  for (const run of runs) {
    const list = pages.get(run.page) ?? [];
    list.push(run);
    pages.set(run.page, list);
  }

  const seenBand = new Set<string>();
  const blocks: string[] = [];
  for (const page of [...pages.keys()].sort((a, b) => a - b)) {
    const lines = linesOnPage(pages.get(page) ?? []).filter((line) => {
      if (/^\d{1,3}$/.test(line.text.trim())) return false;
      if (!isRunningFurniture(line)) return true;
      const key = line.text.trim();
      if (seenBand.has(key)) return false;
      seenBand.add(key);
      return true;
    });
    const pageMarkdown = linesToMarkdown(lines);
    if (!pageMarkdown) continue;
    blocks.push(`<!-- page:${page} -->\n${pageMarkdown}`);
  }
  return blocks.join("\n\n").trim();
}

function isRunningFurniture(line: { text: string; y: number }): boolean {
  const text = line.text.trim();
  const inBand = line.y > 700 || line.y < 56;
  return inBand && text.length < 80;
}

type Line = { text: string; y: number; fontSize: number; x: number };

function linesOnPage(runs: PdfTextRun[]): Line[] {
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const clusters: PdfTextRun[][] = [];
  for (const run of sorted) {
    const cluster = clusters[clusters.length - 1];
    const top = cluster?.[0];
    // Superscripts sit a few points above the baseline. Body lines are ~14pt apart.
    if (top && top.y - run.y <= 5) {
      cluster.push(run);
      continue;
    }
    clusters.push([run]);
  }

  return clusters
    .map((cluster) => joinCluster(cluster))
    .filter((line) => line.text.length > 0);
}

function joinCluster(cluster: PdfTextRun[]): Line {
  const ordered = [...cluster].sort((a, b) => a.x - b.x);
  let text = "";
  let endX = ordered[0]?.x ?? 0;
  let fontSize = 0;
  for (const run of ordered) {
    const piece = run.text.replace(/[ \t]+/g, " ").replace(/^\s+/, "");
    fontSize = Math.max(fontSize, run.fontSize);
    if (!piece.trim()) {
      if (text && !/\s$/.test(text)) text += " ";
      continue;
    }
    const width = Math.max(piece.trim().length, 1) * run.fontSize * 0.52;
    if (text) {
      const gap = run.x - endX;
      const afterPunctuation = /[.!?,;:]["')\]]?$/.test(text) && /^[A-Za-z]/.test(piece);
      const needsSpace =
        (afterPunctuation || gap > run.fontSize * 0.55) && !/\s$/.test(text) && !/^\s/.test(piece);
      text += `${needsSpace ? " " : ""}${piece}`;
    } else {
      text = piece;
    }
    endX = Math.max(endX, run.x) + width;
  }
  return {
    text: cleanLine(text),
    y: Math.min(...cluster.map((run) => run.y)),
    fontSize,
    x: ordered[0]?.x ?? 0,
  };
}

function cleanLine(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\d{1,3}(?=[A-Za-z])/, "")
    .replace(/(?<=[A-Za-z])\d{1,3}$/, "")
    .trim();
}

function linesToMarkdown(lines: Line[]): string {
  if (lines.length === 0) return "";
  const sizes = lines.map((line) => line.fontSize).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] ?? 12;
  const parts: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let lastY = lines[0]?.y ?? 0;

  const flushParagraph = () => {
    const text = paragraph.join(" ").replace(/\s+/g, " ").trim();
    paragraph = [];
    if (text) parts.push(`[paragraph]\n${text}`);
  };
  const flushList = () => {
    if (list.length === 0) return;
    parts.push(`[list]\n${list.map((item) => `- ${item}`).join("\n")}`);
    list = [];
  };

  for (const line of lines) {
    const gap = lastY - line.y;
    lastY = line.y;
    const broken = gap > Math.max(bodySize * 1.45, 18);
    const listItem = listItemText(line.text);
    if (isHeadingLine(line, bodySize)) {
      flushList();
      flushParagraph();
      const level = line.fontSize >= bodySize + 1.5 ? 1 : 2;
      parts.push(`${"#".repeat(level)} ${line.text.trim()}`);
      continue;
    }
    if (listItem) {
      flushParagraph();
      if (broken && list.length > 0) flushList();
      list.push(listItem);
      continue;
    }
    flushList();
    if (broken) flushParagraph();
    paragraph.push(line.text.trim());
  }
  flushList();
  flushParagraph();
  return parts.join("\n\n").trim();
}

function isHeadingLine(line: Line, bodySize: number): boolean {
  const text = line.text.trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 14) return false;
  if (/^\d+[\.)]?$/.test(text)) return false;
  if (line.fontSize >= bodySize + 1.5) return true;
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length >= 8 && letters === letters.toUpperCase() && text.length <= 80;
}

function listItemText(text: string): string | null {
  const match = /^(?:[•·▪◦‣]\s*|[-*–]\s+|\d+[.)]\s+)(.+)$/.exec(text.trim());
  return match?.[1]?.trim() || null;
}

function runsFromContent(source: string): Array<Omit<PdfTextRun, "page">> {
  const tokens = tokenizeContent(source);
  const stack: Operand[] = [];
  const runs: Array<Omit<PdfTextRun, "page">> = [];
  let x = 0;
  let y = 0;
  let fontSize = 12;

  const show = (text: string) => {
    const cleaned = text.replace(/\u0000/g, "");
    if (!cleaned) return;
    runs.push({ text: cleaned, x, y, fontSize });
  };

  for (const token of tokens) {
    if (token.kind !== "op") {
      stack.push(token);
      continue;
    }
    const op = token.value;
    if (op === "BT") {
      x = 0;
      y = 0;
      stack.length = 0;
      continue;
    }
    if (op === "ET") {
      stack.length = 0;
      continue;
    }
    if (op === "Tf") {
      const size = popNum(stack);
      popAny(stack);
      if (size > 0 && size < 200) fontSize = size;
      continue;
    }
    if (op === "Td" || op === "TD") {
      const ty = popNum(stack);
      const tx = popNum(stack);
      x += tx;
      y += ty;
      continue;
    }
    if (op === "Tm") {
      const f = popNum(stack);
      const e = popNum(stack);
      popNum(stack);
      popNum(stack);
      popNum(stack);
      popNum(stack);
      x = e;
      y = f;
      continue;
    }
    if (op === "T*") {
      y -= fontSize * 1.15;
      continue;
    }
    if (op === "Tj") {
      const text = popStr(stack);
      show(text);
      continue;
    }
    if (op === "TJ") {
      const arr = popArr(stack);
      show(joinTj(arr));
      continue;
    }
    if (op === "'") {
      y -= fontSize * 1.15;
      show(popStr(stack));
      continue;
    }
    if (op === '"') {
      const text = popStr(stack);
      popNum(stack);
      popNum(stack);
      y -= fontSize * 1.15;
      show(text);
      continue;
    }
    stack.length = 0;
  }
  return runs;
}

/** Join a TJ array. Kerning numbers are not word spaces. */
export function joinTj(items: Operand[]): string {
  let out = "";
  let pendingSpace = false;
  for (const item of items) {
    if (item.kind === "num") {
      pendingSpace = item.value < WORD_GAP;
      continue;
    }
    if (item.kind !== "str") continue;
    if (pendingSpace && out && !/\s$/.test(out) && !/^\s/.test(item.value)) out += " ";
    out += item.value;
    pendingSpace = false;
  }
  return out;
}

function popNum(stack: Operand[]): number {
  const item = stack.pop();
  return item?.kind === "num" ? item.value : 0;
}

function popStr(stack: Operand[]): string {
  const item = stack.pop();
  return item?.kind === "str" ? item.value : "";
}

function popArr(stack: Operand[]): Operand[] {
  const item = stack.pop();
  return item?.kind === "arr" ? item.value : [];
}

function popAny(stack: Operand[]): void {
  stack.pop();
}

type OpToken = { kind: "op"; value: string };

function tokenizeContent(source: string): Array<Operand | OpToken> {
  const tokens: Array<Operand | OpToken> = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "%") {
      const nl = source.indexOf("\n", i);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\0" || ch === "\f") {
      i += 1;
      continue;
    }
    if (ch === "(") {
      const parsed = readLiteralString(source, i);
      tokens.push({ kind: "str", value: parsed.value });
      i = parsed.next;
      continue;
    }
    if (ch === "<" && source[i + 1] !== "<") {
      const end = source.indexOf(">", i + 1);
      if (end < 0) break;
      const hex = source.slice(i + 1, end).replace(/\s+/g, "");
      const text = decodeHexString(hex);
      if (text) tokens.push({ kind: "str", value: text });
      i = end + 1;
      continue;
    }
    if (ch === "<" && source[i + 1] === "<") {
      i += 2;
      continue;
    }
    if (ch === ">") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      const parsed = readArray(source, i + 1);
      tokens.push({ kind: "arr", value: parsed.items });
      i = parsed.next;
      continue;
    }
    if (ch === "]") {
      tokens.push({ kind: "op", value: "]" });
      i += 1;
      continue;
    }
    if (ch === "/") {
      const start = i + 1;
      i = start;
      while (i < source.length && !isDelim(source[i]!)) i += 1;
      tokens.push({ kind: "name", value: source.slice(start, i) });
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "." || (ch >= "0" && ch <= "9")) {
      const start = i;
      i += 1;
      while (i < source.length && /[0-9.]/.test(source[i]!)) i += 1;
      const value = Number(source.slice(start, i));
      if (Number.isFinite(value)) tokens.push({ kind: "num", value });
      continue;
    }
    const start = i;
    while (i < source.length && !isDelim(source[i]!)) i += 1;
    const word = source.slice(start, i);
    if (word) tokens.push({ kind: "op", value: word });
  }
  return tokens;
}

function isDelim(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\0" || ch === "\f" ||
    ch === "(" || ch === ")" || ch === "<" || ch === ">" || ch === "[" || ch === "]" ||
    ch === "{" || ch === "}" || ch === "/" || ch === "%";
}

function readArray(source: string, start: number): { items: Operand[]; next: number } {
  const items: Operand[] = [];
  let i = start;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\0") {
      i += 1;
      continue;
    }
    if (ch === "]") return { items, next: i + 1 };
    if (ch === "(") {
      const parsed = readLiteralString(source, i);
      items.push({ kind: "str", value: parsed.value });
      i = parsed.next;
      continue;
    }
    if (ch === "<" && source[i + 1] !== "<") {
      const end = source.indexOf(">", i + 1);
      if (end < 0) break;
      const text = decodeHexString(source.slice(i + 1, end).replace(/\s+/g, ""));
      if (text) items.push({ kind: "str", value: text });
      i = end + 1;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "." || (ch >= "0" && ch <= "9")) {
      const numStart = i;
      i += 1;
      while (i < source.length && /[0-9.]/.test(source[i]!)) i += 1;
      const value = Number(source.slice(numStart, i));
      if (Number.isFinite(value)) items.push({ kind: "num", value });
      continue;
    }
    if (ch === "[") {
      const nested = readArray(source, i + 1);
      items.push({ kind: "arr", value: nested.items });
      i = nested.next;
      continue;
    }
    i += 1;
  }
  return { items, next: i };
}

function readLiteralString(source: string, start: number): { value: string; next: number } {
  let i = start + 1;
  let out = "";
  let depth = 1;
  while (i < source.length && depth > 0) {
    const ch = source[i]!;
    if (ch === "\\") {
      const next = source[i + 1] ?? "";
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "(" || next === ")" || next === "\\") out += next;
      else if (next >= "0" && next <= "7") {
        let oct = next;
        let j = i + 2;
        while (j < i + 4 && j < source.length && source[j]! >= "0" && source[j]! <= "7" && oct.length < 3) {
          oct += source[j]!;
          j += 1;
        }
        out += String.fromCharCode(parseInt(oct, 8));
        i = j;
        continue;
      } else if (next === "\n" || next === "\r") {
        i += next === "\r" && source[i + 2] === "\n" ? 3 : 2;
        continue;
      } else {
        out += next;
      }
      i += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { value: out, next: i + 1 };
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { value: out, next: i };
}

function decodeHexString(hex: string): string {
  if (hex.length < 2 || hex.length % 2 !== 0) return "";
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    const value = Number.parseInt(hex.slice(i, i + 2), 16);
    if (!Number.isFinite(value)) return "";
    bytes.push(value);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  if (bytes.some((byte) => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13)) return "";
  return String.fromCharCode(...bytes);
}
