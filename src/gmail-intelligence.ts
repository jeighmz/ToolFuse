import { address, type Mail } from "./gmail-message.js";

export const gmailViews = ["triage", "digest", "radar"] as const;
export type GmailView = (typeof gmailViews)[number];
export function isGmailView(value: string): value is GmailView {
  return gmailViews.some((view) => view === value);
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const intents = ["needs-reply", "invoice", "FYI", "spam-candidate"] as const;
type Intent = (typeof intents)[number];
type Item = {
  at: number;
  subject: string;
  contact: string;
  summary: string;
  tags?: { at: number; from: string; intent: Intent }[];
  actions?: string[];
  deadlines?: string[];
  draft?: string;
};
export type GmailReport = {
  view: GmailView;
  title: string;
  brief: string;
  groups: { label: string; items: Item[] }[];
};

export function threadQuery(view: GmailView, now: number): string {
  if (view === "triage") return "in:inbox";
  // Gmail's after: is exclusive and second-precision. Recheck each message in milliseconds.
  const after = Math.floor((now - (view === "digest" ? DAY : 30 * DAY)) / 1000) - 1;
  return view === "digest" ? `after:${after} -in:sent` : `after:${after} {in:sent to:me cc:me}`;
}

const spam = /\b(?:claim (?:your |a )?(?:free )?(?:prize|reward)|you(?:'ve| have)? won|lottery winner|guaranteed returns?|risk.free investment|verify your (?:password|account immediately)|send (?:me |your )?(?:password|verification code|gift cards?)|click here to claim|free money|act now.{0,40}click)\b/i;
const invoice = /\b(?:invoices?|payment (?:due|overdue|reminder)|amount due|past due|balance due|billing statement|bill attached)\b/i;
const request = /\b(?:(?:can|could|would|will|should) (?:you|we)|are you (?:able|available)|let me know|please (?!note\b|find attached\b|do not reply\b)|(?:I|we) need you to|action required|reply requested|your (?:approval|feedback) is needed|need(?:s)? (?:your )?(?:approval|confirmation))\b/i;
const task = /^(?:[-*•]\s*)?(?:to-?do|action(?: item)?|next step|send|submit|approve|review|confirm|schedule|sign|pay|share|complete|provide|deliver|prepare|respond|reply)\b/i;
const resolved = /\b(?:no (?:reply|response|action) (?:is )?(?:needed|required)|never mind|nevermind|all (?:set|sorted)|issue resolved|disregard (?:this|my)|already (?:handled|resolved))\b/i;
const weekday = String.raw`(?:next |this )?(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)`;
const calendarDate = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?|\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?`;
const date = String.raw`(?:today|tomorrow|tonight|${weekday}|${calendarDate})`;
const time = String.raw`(?:EOD|COB|end of (?:the )?(?:day|week)|noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})`;
const deadline = new RegExp(String.raw`\b(?:due(?: date)?|deadline|by|before|no later than)\b(?:\s+(?:is|on|by|at))?[\s:–-]+(${date}(?:(?:,?\s+(?:at |by )?)${time})?|${time}(?:\s+(?:on )?${date})?)\b`, "gi");

function compact(text: string, max = 140): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : line.slice(0, max - 1).trimEnd() + "…";
}

function unique(lines: string[]): string[] {
  return [...new Set(lines)];
}

function analyze(mail: Mail) {
  const subject = mail.subject.replace(/^(?:(?:re|fw|fwd):\s*)+/i, "");
  const content = `${subject}\n${mail.text}`;
  const lines = mail.text.split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim())
    .filter((s) => s && !/^(?:hi|hello|dear|hey)(?: [\w'-]+)?[,!]?$|^(?:thanks|regards)[!,]?$/i.test(s));
  const isSpam = spam.test(content);
  const closed = resolved.test(mail.text);
  const actions = closed || isSpam ? [] : lines.filter((s) =>
    request.test(s) || task.test(s) || (!mail.automated && s.includes("?") && !/^https?:/i.test(s)));
  if (!actions.length && !closed && !isSpam && !/^re:/i.test(mail.subject) &&
      (request.test(subject) || task.test(subject) || (!mail.automated && subject.endsWith("?")))) actions.push(subject);
  const deadlines = isSpam ? [] : unique(Array.from(content.matchAll(deadline), (match) => compact(match[1]!)));
  const intent: Intent = isSpam ? "spam-candidate" : invoice.test(content) ? "invoice"
    : actions.length && !mail.automated ? "needs-reply" : "FYI";
  const summary = compact(actions[0] ?? lines.find((line) => invoice.test(line)) ?? lines[0] ?? subject);
  return { intent, summary, closed, actions: unique(actions.map((line) => compact(line))), deadlines };
}

function item(mail: Mail, summary: string): Item {
  return { at: mail.at, subject: compact(mail.subject, 100), contact: compact(mail.sent ? mail.to : mail.from, 100), summary };
}

function triage(thread: Mail[], groups: Map<string, Item[]>): number {
  const incoming = thread.filter((mail) => !mail.sent && mail.inbox);
  if (!incoming.length) return 0;
  const tagged = incoming.map((mail) => ({ mail, ...analyze(mail) }));
  const lastSent = thread.findLastIndex((mail) => mail.sent);
  const latest = tagged.at(-1)!;
  const replied = lastSent === thread.length - 1;
  const open = tagged.findLast(({ mail, intent }) => intent === "needs-reply" &&
    (lastSent === -1 || mail.at > thread[lastSent]!.at));
  const focus = !latest.closed && latest.intent === "FYI" && open ? open : latest;
  const bucket = replied && focus.intent === "needs-reply" ? "FYI" : focus.intent;
  groups.get(bucket)!.push({
    ...item(focus.mail, replied ? `Replied · ${focus.summary}` : focus.summary),
    at: latest.mail.at,
    tags: tagged.map(({ mail, intent }) => ({ at: mail.at, from: compact(mail.from, 100), intent })),
  });
  return tagged.length;
}

function projectOrContact(mail: Mail): string {
  const project = mail.subject.match(/^(?:re:\s*|fw(?:d)?:\s*)*(?:\[([^\]]{1,60})\]|project\s+([^:|–—]{1,50}?)(?:\s+-\s+|[:|–—]|$))/i);
  const name = project?.[1] ?? project?.[2];
  return name ? `Project: ${name.trim()}` : address(mail.from) || "Unknown contact";
}

function digest(thread: Mail[], groups: Map<string, Item[]>, now: number): number {
  const recent = thread.filter((mail) => !mail.sent && mail.at >= now - DAY);
  if (!recent.length) return 0;
  const byContact = new Map<string, Item>();
  for (const mail of recent) {
    const label = projectOrContact(mail);
    const prior = byContact.get(label);
    const facts = analyze(mail);
    byContact.set(label, {
      ...item(mail, facts.summary),
      actions: unique([...(prior?.actions ?? []), ...facts.actions]),
      deadlines: unique([...(prior?.deadlines ?? []), ...facts.deadlines]),
    });
  }
  for (const [label, entry] of byContact) {
    const group = groups.get(label) ?? [];
    group.push(entry);
    groups.set(label, group);
  }
  return recent.length;
}

function radar(thread: Mail[], groups: Map<string, Item[]>, now: number) {
  const last = thread.at(-1);
  if (!last || last.at < now - 30 * DAY) return;
  const topic = compact(last.subject.replace(/^(?:(?:re|fw|fwd):\s*)+/i, ""), 80);
  const facts = analyze(last);
  if (facts.closed || facts.intent === "spam-candidate") return;
  if (last.sent) {
    if (last.at > now - 48 * HOUR || !last.to || /no[.-]?reply@/i.test(last.to)) return;
    const hours = Math.floor((now - last.at) / HOUR);
    groups.get("Waiting on them")!.push({
      ...item(last, `No response in ${Math.floor(hours / 24)} days · ${facts.summary}`),
      draft: `Hi, just following up on “${topic}”. Is there an update, or anything you need from me?`,
    });
    return;
  }
  // Only consider incoming requests since our most recent reply.
  const sent = thread.findLastIndex((mail) => mail.sent);
  const pending = thread.slice(sent + 1).filter((mail) => !mail.automated &&
    mail.at >= now - 30 * DAY && (sent >= 0 || mail.direct));
  for (const mail of pending.reverse()) {
    const { intent, closed, actions, deadlines } = analyze(mail);
    if (closed) break;
    if (!actions.length || intent === "spam-candidate") continue;
    const timing = deadlines.length ? `I’ve noted the deadline of ${deadlines[0]}.` : "Is there a deadline I should keep in mind?";
    groups.get("Needs your answer")!.push({
      ...item(mail, actions[0]!),
      draft: `Hi, thanks for checking in about “${topic}”. I’ll look into this and get back to you. ${timing}`,
    });
    break;
  }
}

/** Consume one full conversation at a time; keep only the display fields. */
export async function buildGmailReport(view: GmailView, threads: AsyncIterable<Mail[]> | Iterable<Mail[]>, now: number): Promise<GmailReport> {
  const labels = view === "triage" ? intents : view === "radar" ? ["Needs your answer", "Waiting on them"] : [];
  const groups = new Map<string, Item[]>(labels.map((label) => [label, []]));
  let messages = 0;
  for await (const input of threads) {
    const thread = input.filter((mail) => mail.at <= now);
    if (view === "triage") messages += triage(thread, groups);
    else if (view === "digest") messages += digest(thread, groups, now);
    else radar(thread, groups, now);
  }
  const sections = Array.from(groups, ([label, items]) => ({
    label, items: items.sort((a, b) => b.at - a.at),
  }));
  const all = sections.flatMap((group) => group.items);
  if (view === "digest") {
    const actions = all.flatMap((entry) => entry.actions ?? []);
    const deadlines = unique(all.flatMap((entry) => entry.deadlines ?? []));
    const brief = [
      `Last 24 hours · ${messages} received · ${sections.length} groups · ${actions.length} action items`,
      deadlines.length ? `Deadlines: ${deadlines.slice(0, 4).join(", ")}` : "",
      actions.length ? `Focus: ${actions.slice(0, 2).join(" / ")}` : "",
    ].filter(Boolean).join("\n");
    return { view, title: "Daily digest", brief, groups: sections };
  }
  if (view === "radar") {
    return { view, title: "Follow-up radar", brief: `${all.length} follow-ups · Last 30 days · Drafts stay local`, groups: sections };
  }
  return { view, title: "Inbox triage", brief: `${messages} inbox messages · ${all.length} threads · Local tags only`, groups: sections };
}

export function renderGmailReport(report: GmailReport): string {
  const lines = [report.title, report.brief];
  for (const { label, items } of report.groups) {
    lines.push("", `${label} (${items.length})`);
    for (const row of items) {
      lines.push(`  ${row.contact} · ${row.subject} — ${row.summary}`);
      if (row.tags && row.tags.length > 1) lines.push(`    Messages: ${row.tags.map((tag) => tag.intent).join(" → ")}`);
      for (const action of row.actions ?? []) lines.push(`    Action: ${action}`);
      if (row.deadlines?.length) lines.push(`    Deadlines: ${row.deadlines.join(", ")}`);
      if (row.draft) lines.push(`    Local draft: ${row.draft}`);
    }
  }
  return lines.join("\n");
}
