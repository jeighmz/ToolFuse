import { htmlToText } from "./rag-ingest-parse.js";

type Part = {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; attachmentId?: string };
  parts?: Part[];
};

export type GmailMessage = {
  id: string;
  internalDate?: string;
  labelIds?: string[];
  snippet?: string;
  payload?: Part;
};

export type Mail = {
  at: number;
  subject: string;
  from: string;
  to: string;
  sent: boolean;
  inbox: boolean;
  direct: boolean;
  automated: boolean;
  text: string;
};

// Headers and message text are untrusted, including when printed to a terminal.
function clean(value: string): string {
  return value.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/[^\S\n]+/g, " ").trim();
}

export function header(part: Part | undefined, name: string): string {
  const value = part?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  return clean(value).replace(/\s+/g, " ");
}

function bodyText(message: GmailMessage): string {
  const plain: string[] = [];
  const html: string[] = [];
  function visit(part: Part) {
    if (part.filename || part.body?.attachmentId || /^attachment/i.test(header(part, "content-disposition"))) return;
    const mime = part.mimeType?.toLowerCase();
    if (mime === "message/rfc822") return;
    if (part.body?.data && (mime === "text/plain" || mime === "text/html")) {
      const text = Buffer.from(part.body.data, "base64url").toString("utf8");
      if (mime === "text/plain") plain.push(text);
      else html.push(htmlToText(text.split(/<blockquote\b|<div\b[^>]*class=["']gmail_quote/i, 1)[0]!));
    }
    part.parts?.forEach(visit);
  }
  if (message.payload) visit(message.payload);
  const body = plain.join("\n").trim() || html.join("\n").trim() || message.snippet || "";
  // A previous sender's quoted question must not reopen an answered conversation.
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(?:on .{1,300}wrote:|--+\s*(?:original message|forwarded message)|--\s*$)/i.test(line)) break;
    if (!/^\s*>/.test(line)) lines.push(line);
  }
  return clean(lines.join("\n"));
}

export function address(value: string): string {
  return (value.match(/<([^<>]+@[^<>]+)>/)?.[1] ?? value).trim().toLowerCase();
}

export function normalizeThread(messages: GmailMessage[], email: string): Mail[] {
  const self = email.toLowerCase();
  const thread: Mail[] = [];
  for (const message of messages) {
    const labels = message.labelIds ?? [];
    if (labels.some((label) => ["TRASH", "SPAM", "DRAFT"].includes(label))) continue;
    const field = (name: string) => header(message.payload, name);
    const at = Number(message.internalDate) || Date.parse(field("date"));
    if (!Number.isFinite(at)) continue;
    const from = field("from");
    const to = field("to");
    const auto = field("auto-submitted");
    thread.push({
      at, from, to, subject: field("subject") || "(No subject)",
      sent: labels.includes("SENT") || address(from) === self,
      inbox: labels.includes("INBOX"),
      direct: [to, field("cc")].some((line) => line.split(",").some((entry) => address(entry) === self)),
      automated: Boolean((auto && auto.toLowerCase() !== "no") || field("list-id") ||
        /\b(?:no[._-]?reply|do[._-]?not[._-]?reply|mailer-daemon)\b/i.test(address(from))),
      text: bodyText(message),
    });
  }
  return thread.sort((a, b) => a.at - b.at);
}
