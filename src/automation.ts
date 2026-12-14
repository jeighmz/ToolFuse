import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { findProvider } from "./catalog.js";
import { UserError } from "./errors.js";
import { containsSecretLike } from "./redact.js";
import { suggestionFor } from "./recommendations.js";
import { assertSafeCwd, loadWorkspace, saveWorkspace } from "./store.js";
import type { Catalog, ConnectorState, Provider, Workspace } from "./types.js";

export type ModelProfile = "private" | "fast" | "frontier";

export type NodeKind = "trigger" | "tool" | "condition" | "approval" | "agent" | "knowledge";

export type ToolAction = "read" | "draft" | "send" | "check" | "text" | "call" | "post" | "charge";

export type PaletteGroupId =
  | "mail"
  | "call"
  | "calendar"
  | "payments"
  | "records"
  | "chat"
  | "knowledge"
  | "logic";

export type AutomationNode = {
  id: string;
  kind: NodeKind;
  label: string;
  x: number;
  y: number;
  providerId?: string;
  action?: ToolAction;
  event?: string;
  whenField?: string;
  whenEquals?: string;
  goal?: string;
  allowedToolIds?: string[];
  modelProfile?: ModelProfile;
  stopWhen?: string;
  knowledge?: "rag" | "sql";
};

export type AutomationEdge = {
  id: string;
  from: string;
  to: string;
  when?: "yes" | "no";
  payload?: Record<string, string>;
};

export type AutomationGraph = {
  version: 1;
  id: string;
  name: string;
  templateId?: string;
  nodes: AutomationNode[];
  edges: AutomationEdge[];
  updatedAt: string;
};

export type PaletteField = {
  id: string;
  label: string;
  kind: "secret" | "text";
  hint: string;
  patternHint?: string;
};

export type PaletteConnect =
  | { auth: "oauth"; note: string }
  | { auth: "fields"; fields: PaletteField[] };

export type PaletteItem = {
  id: string;
  kind: "tool" | "knowledge" | "logic";
  logic?: "trigger" | "condition" | "approval" | "agent";
  providerId?: string;
  knowledge?: "rag" | "sql";
  label: string;
  group: PaletteGroupId;
  groupLabel: string;
  state: "lit" | "dimmed";
  hint: string;
  defaultAction?: ToolAction;
  connect?: PaletteConnect;
};

export type PaletteBuildOptions = {
  /** Local or connected vector store can answer even before a database is ready. */
  ragReady?: boolean;
};

const GROUP_LABELS: Record<PaletteGroupId, string> = {
  mail: "Mail",
  call: "Call",
  calendar: "Calendar",
  payments: "Payments",
  records: "Records",
  chat: "Chat",
  knowledge: "Knowledge",
  logic: "Logic",
};

const GROUP_ORDER: PaletteGroupId[] = [
  "mail",
  "call",
  "calendar",
  "payments",
  "records",
  "chat",
  "knowledge",
  "logic",
];

const PROVIDER_GROUP: Record<string, PaletteGroupId> = {
  gmail: "mail",
  twilio: "call",
  "google-calendar": "calendar",
  calendly: "calendar",
  stripe: "payments",
  square: "payments",
  shopify: "payments",
  quickbooks: "payments",
  slack: "chat",
};

const ACTIONS = new Set<ToolAction>(["read", "draft", "send", "check", "text", "call", "post", "charge"]);
const PROFILES = new Set<ModelProfile>(["private", "fast", "frontier"]);
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NODE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/;
const DOC_PROVIDERS = new Set(["notion", "airtable", "wordpress", "firebase"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoSecret(value: string, ctx: string): void {
  if (containsSecretLike(value)) {
    throw new UserError(`${ctx} looks like a saved key. Leave keys in the connect form.`);
  }
}

export function paletteGroupFor(provider: Provider): PaletteGroupId {
  return PROVIDER_GROUP[provider.id] ?? "records";
}

export function defaultToolAction(group: PaletteGroupId): ToolAction {
  if (group === "mail" || group === "chat") return "draft";
  if (group === "call") return "text";
  if (group === "calendar") return "check";
  return "read";
}

export function isSideEffectAction(action: ToolAction | undefined): boolean {
  return action === "send" || action === "text" || action === "call" || action === "post" || action === "charge";
}

function connectorLit(connector: ConnectorState | undefined): boolean {
  return Boolean(connector && connector.status === "ready" && connector.formatOk !== false);
}

function findConnector(workspace: Workspace, providerId: string): ConnectorState | undefined {
  return workspace.connectors.find((entry) => entry.providerId === providerId);
}

function connectSpec(provider: Provider): PaletteConnect | undefined {
  if (provider.auth.type === "oauth") return { auth: "oauth", note: provider.auth.note };
  return {
    auth: "fields",
    fields: provider.auth.fields.map((field) => {
      const spec: PaletteField = {
        id: field.id,
        label: field.label,
        kind: field.kind,
        hint: field.hint,
      };
      if (field.patternHint && !containsSecretLike(field.patternHint)) spec.patternHint = field.patternHint;
      return spec;
    }),
  };
}

function fieldsFormatOk(provider: Provider, values: Record<string, string>): boolean | null {
  if (provider.auth.type !== "fields") return null;
  let sawPattern = false;
  for (const field of provider.auth.fields) {
    if (!field.pattern) continue;
    const value = values[field.id];
    if (value === undefined) continue;
    sawPattern = true;
    if (!new RegExp(field.pattern).test(value)) return false;
  }
  return sawPattern ? true : null;
}

export function buildPalette(
  catalog: Catalog,
  workspace: Workspace,
  options: PaletteBuildOptions = {},
): PaletteItem[] {
  const items: PaletteItem[] = [];
  for (const provider of catalog.providers) {
    const group = paletteGroupFor(provider);
    const connector = findConnector(workspace, provider.id);
    const lit = connectorLit(connector);
    let hint = provider.hint;
    if (lit) hint = "On this plan. Drag it onto the canvas.";
    else if (connector?.status === "pending-oauth") hint = "Sign-in is still waiting. Drop it to see how to connect.";
    else if (connector?.formatOk === false) hint = "The key on file does not match the usual shape.";
    else hint = "Not connected yet. Drop it to connect.";
    const item: PaletteItem = {
      id: `tool:${provider.id}`,
      kind: "tool",
      providerId: provider.id,
      label: provider.label,
      group,
      groupLabel: GROUP_LABELS[group],
      state: lit ? "lit" : "dimmed",
      hint,
      defaultAction: defaultToolAction(group),
    };
    if (!lit) {
      const connect = connectSpec(provider);
      if (connect) item.connect = connect;
    }
    items.push(item);
  }

  const databaseReady = catalog.providers.some(
    (provider) => provider.group === "database" && connectorLit(findConnector(workspace, provider.id)),
  );
  const docsReady = catalog.providers.some(
    (provider) => DOC_PROVIDERS.has(provider.id) && connectorLit(findConnector(workspace, provider.id)),
  );
  const ragLit = Boolean(options.ragReady) || databaseReady || docsReady;
  const sqlLit = databaseReady;

  items.push({
    id: "knowledge:rag",
    kind: "knowledge",
    knowledge: "rag",
    label: "Ask records",
    group: "knowledge",
    groupLabel: GROUP_LABELS.knowledge,
    state: ragLit ? "lit" : "dimmed",
    hint: ragLit ? "Answers from the document index." : "Connect a database or document source above.",
  });
  items.push({
    id: "knowledge:sql",
    kind: "knowledge",
    knowledge: "sql",
    label: "Ask tables",
    group: "knowledge",
    groupLabel: GROUP_LABELS.knowledge,
    state: sqlLit ? "lit" : "dimmed",
    hint: sqlLit ? "Answers from the database on this plan." : "Connect a database above.",
  });

  const logic: Array<Pick<PaletteItem, "id" | "logic" | "label" | "hint">> = [
    { id: "logic:trigger", logic: "trigger", label: "Start", hint: "Where the job begins." },
    { id: "logic:condition", logic: "condition", label: "If / then", hint: "Yes and no arrows." },
    { id: "logic:approval", logic: "approval", label: "Approval", hint: "Wait before anything is sent." },
    { id: "logic:agent", logic: "agent", label: "Agent", hint: "One job, with a model profile." },
  ];
  for (const entry of logic) {
    items.push({
      id: entry.id,
      kind: "logic",
      logic: entry.logic,
      label: entry.label,
      group: "logic",
      groupLabel: GROUP_LABELS.logic,
      state: "lit",
      hint: entry.hint,
    });
  }

  const rank = new Map(GROUP_ORDER.map((id, index) => [id, index]));
  return items.sort((a, b) => {
    const groupDelta = (rank.get(a.group) ?? 99) - (rank.get(b.group) ?? 99);
    if (groupDelta !== 0) return groupDelta;
    if (a.state !== b.state) return a.state === "lit" ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

function expectId(value: unknown, ctx: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new UserError(`${ctx} has an id this canvas cannot store.`);
  }
  return value;
}

function expectShort(value: unknown, ctx: string, max: number): string {
  if (typeof value !== "string") throw new UserError(`${ctx} is missing text.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw new UserError(`${ctx} needs text under ${max} characters.`);
  assertNoSecret(trimmed, ctx);
  return trimmed;
}

function optionalShort(value: unknown, ctx: string, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return expectShort(value, ctx, max);
}

function expectPosition(value: unknown, ctx: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 4000) {
    throw new UserError(`${ctx} is off the canvas.`);
  }
  return Math.round(value);
}

function parsePayload(value: unknown, ctx: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new UserError(`${ctx} payload is not a small set of notes.`);
  const entries = Object.entries(value);
  if (entries.length > 8) throw new UserError(`${ctx} payload has too many notes.`);
  const payload: Record<string, string> = {};
  for (const [key, entry] of entries) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key)) throw new UserError(`${ctx} payload has a bad note name.`);
    if (typeof entry !== "string" || entry.length > 200) throw new UserError(`${ctx} payload notes stay short.`);
    assertNoSecret(entry, `${ctx} payload`);
    payload[key] = entry;
  }
  return payload;
}

function parseNode(value: unknown, index: number, catalog: Catalog): AutomationNode {
  const ctx = `Step ${index + 1}`;
  if (!isRecord(value)) throw new UserError(`${ctx} is not an icon.`);
  const kind = value.kind;
  if (
    kind !== "trigger" &&
    kind !== "tool" &&
    kind !== "condition" &&
    kind !== "approval" &&
    kind !== "agent" &&
    kind !== "knowledge"
  ) {
    throw new UserError(`${ctx} is an unknown icon.`);
  }
  const node: AutomationNode = {
    id: expectId(value.id, ctx, NODE_ID_PATTERN),
    kind,
    label: expectShort(value.label, `${ctx} name`, 80),
    x: expectPosition(value.x, ctx),
    y: expectPosition(value.y, ctx),
  };
  if (kind === "tool") {
    const providerId = expectId(value.providerId, ctx, /^[a-z0-9][a-z0-9-]{0,63}$/);
    const provider = findProvider(catalog, providerId);
    if (!provider) throw new UserError(`${ctx} uses a tool this catalog does not know (${providerId}).`);
    node.providerId = providerId;
    const action = value.action === undefined ? defaultToolAction(paletteGroupFor(provider)) : value.action;
    if (typeof action !== "string" || !ACTIONS.has(action as ToolAction)) {
      throw new UserError(`${ctx} has an unknown action.`);
    }
    node.action = action as ToolAction;
  }
  if (kind === "trigger") {
    node.event = optionalShort(value.event, `${ctx} start`, 80) ?? "manual";
    if (value.providerId !== undefined && value.providerId !== null && value.providerId !== "") {
      const providerId = expectId(value.providerId, ctx, /^[a-z0-9][a-z0-9-]{0,63}$/);
      if (!findProvider(catalog, providerId)) {
        throw new UserError(`${ctx} names a tool this catalog does not know (${providerId}).`);
      }
      node.providerId = providerId;
    }
  }
  if (kind === "condition") {
    node.whenField = optionalShort(value.whenField, `${ctx} check`, 40) ?? "availability";
    node.whenEquals = optionalShort(value.whenEquals, `${ctx} match`, 80) ?? "open";
  }
  if (kind === "agent") {
    node.goal = optionalShort(value.goal, `${ctx} goal`, 500) ?? "Draft the next message. Do not send it.";
    node.stopWhen = optionalShort(value.stopWhen, `${ctx} stop`, 200) ?? "Stop after one draft.";
    const profile = value.modelProfile === undefined ? "private" : value.modelProfile;
    if (typeof profile !== "string" || !PROFILES.has(profile as ModelProfile)) {
      throw new UserError(`${ctx} has an unknown model profile.`);
    }
    node.modelProfile = profile as ModelProfile;
    if (value.allowedToolIds !== undefined && value.allowedToolIds !== null) {
      if (!Array.isArray(value.allowedToolIds)) throw new UserError(`${ctx} tool list is unreadable.`);
      node.allowedToolIds = value.allowedToolIds.map((entry, toolIndex) =>
        expectId(entry, `${ctx} tool ${toolIndex + 1}`, NODE_ID_PATTERN),
      );
    } else {
      node.allowedToolIds = [];
    }
  }
  if (kind === "knowledge") {
    const knowledge = value.knowledge === undefined ? "rag" : value.knowledge;
    if (knowledge !== "rag" && knowledge !== "sql") throw new UserError(`${ctx} knowledge source is unknown.`);
    node.knowledge = knowledge;
  }
  return node;
}

function parseEdge(value: unknown, index: number): AutomationEdge {
  const ctx = `Arrow ${index + 1}`;
  if (!isRecord(value)) throw new UserError(`${ctx} is not an arrow.`);
  const edge: AutomationEdge = {
    id: expectId(value.id, ctx, NODE_ID_PATTERN),
    from: expectId(value.from, ctx, NODE_ID_PATTERN),
    to: expectId(value.to, ctx, NODE_ID_PATTERN),
  };
  if (value.when !== undefined && value.when !== null && value.when !== "") {
    if (value.when !== "yes" && value.when !== "no") throw new UserError(`${ctx} must be a yes or no branch.`);
    edge.when = value.when;
  }
  const payload = parsePayload(value.payload, ctx);
  if (payload && Object.keys(payload).length > 0) edge.payload = payload;
  return edge;
}

/** Parse and validate a canvas graph. Tool ids must be catalog providers. Agents may only name tool icons on this graph. */
export function parseAutomationGraph(value: unknown, catalog: Catalog): AutomationGraph {
  if (!isRecord(value)) throw new UserError("That automation is not a canvas.");
  if (value.version !== 1) throw new UserError("This automation was written by a different version of tfai.");
  const id = expectId(value.id, "Automation", ID_PATTERN);
  const name = expectShort(value.name, "Automation name", 80);
  if (!Array.isArray(value.nodes) || value.nodes.length === 0) {
    throw new UserError("Add at least one icon before saving.");
  }
  if (value.nodes.length > 40) throw new UserError("This canvas has too many icons.");
  if (!Array.isArray(value.edges)) throw new UserError("Arrows are missing.");
  if (value.edges.length > 80) throw new UserError("This canvas has too many arrows.");
  const nodes = value.nodes.map((node, index) => parseNode(node, index, catalog));
  const edges = value.edges.map((edge, index) => parseEdge(edge, index));
  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) throw new UserError(`Two icons share the id ${node.id}.`);
    nodeIds.add(node.id);
  }
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) throw new UserError(`Two arrows share the id ${edge.id}.`);
    edgeIds.add(edge.id);
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      throw new UserError("An arrow points at a missing icon.");
    }
    if (edge.from === edge.to) throw new UserError("An arrow cannot loop back onto the same icon.");
    const source = nodes.find((node) => node.id === edge.from);
    if (source?.kind === "condition" && !edge.when) {
      throw new UserError(`The if/then icon ${source.label} needs a yes or no arrow.`);
    }
    if (source && source.kind !== "condition" && edge.when) {
      throw new UserError(`Only an if/then icon can have a yes or no arrow.`);
    }
  }
  const tools = new Set(nodes.filter((node) => node.kind === "tool").map((node) => node.id));
  for (const node of nodes) {
    if (node.kind !== "agent") continue;
    for (const toolId of node.allowedToolIds ?? []) {
      if (!tools.has(toolId)) {
        throw new UserError(`${node.label} may only use tool icons on this same canvas.`);
      }
    }
  }
  let templateId: string | undefined;
  if (value.templateId !== undefined && value.templateId !== null && value.templateId !== "") {
    templateId = expectId(value.templateId, "Template", ID_PATTERN);
  }
  const updatedAt =
    typeof value.updatedAt === "string" && value.updatedAt.trim()
      ? value.updatedAt
      : new Date().toISOString();
  return { version: 1, id, name, templateId, nodes, edges, updatedAt };
}

export function automationsDir(cwd: string): string {
  return path.join(cwd, ".tfai", "automations");
}

async function ensureAutomationsDir(cwd: string): Promise<string> {
  assertSafeCwd(cwd);
  const dir = automationsDir(cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(path.join(cwd, ".tfai"), 0o700);
  await chmod(dir, 0o700);
  return dir;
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

export async function listAutomations(cwd: string, catalog: Catalog): Promise<AutomationGraph[]> {
  let names: string[];
  try {
    names = await readdir(automationsDir(cwd));
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") return [];
    throw err;
  }
  const graphs: AutomationGraph[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(automationsDir(cwd), name);
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      throw new UserError(`Could not read .tfai/automations/${name}.`);
    }
    try {
      graphs.push(parseAutomationGraph(JSON.parse(raw) as unknown, catalog));
    } catch (err) {
      if (err instanceof UserError) throw new UserError(`${name}: ${err.message}`);
      throw new UserError(`Could not read .tfai/automations/${name}.`);
    }
  }
  return graphs.sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveAutomation(cwd: string, catalog: Catalog, value: unknown): Promise<AutomationGraph> {
  const graph = parseAutomationGraph(value, catalog);
  graph.updatedAt = new Date().toISOString();
  const dir = await ensureAutomationsDir(cwd);
  await writeAtomic(path.join(dir, `${graph.id}.json`), `${JSON.stringify(graph, null, 2)}\n`);
  return graph;
}

function providerLabel(catalog: Catalog, providerId: string): string {
  return findProvider(catalog, providerId)?.label ?? providerId;
}

function pickProvider(workspace: Workspace, preferred: readonly string[], fallback: string): string {
  const ready = preferred.find((id) => connectorLit(findConnector(workspace, id)));
  if (ready) return ready;
  const listed = preferred.find((id) => findConnector(workspace, id));
  return listed ?? fallback;
}

function stamp(workspace: Workspace, graph: Omit<AutomationGraph, "updatedAt">): AutomationGraph {
  return { ...graph, updatedAt: workspace.updatedAt };
}

function inboxTemplate(workspace: Workspace, catalog: Catalog): AutomationGraph {
  const providerId = pickProvider(workspace, ["gmail", "slack"], "gmail");
  const label = providerLabel(catalog, providerId);
  return stamp(workspace, {
    version: 1,
    id: "inbox-draft",
    name: "Inbox drafts",
    templateId: "inbox-draft",
    nodes: [
      {
        id: "start",
        kind: "trigger",
        label: `New ${label}`,
        x: 40,
        y: 80,
        providerId,
        event: "message",
      },
      {
        id: "draft",
        kind: "agent",
        label: "Draft reply",
        x: 280,
        y: 72,
        goal: "Draft a short reply the owner can send. Use the records answer. Do not send it.",
        stopWhen: "Stop after one draft.",
        modelProfile: "private",
        allowedToolIds: [],
      },
      {
        id: "records",
        kind: "knowledge",
        label: "Ask records",
        x: 520,
        y: 80,
        knowledge: "rag",
      },
      {
        id: "approve",
        kind: "approval",
        label: "Wait to send",
        x: 760,
        y: 80,
      },
    ],
    edges: [
      { id: "e1", from: "start", to: "draft" },
      { id: "e2", from: "draft", to: "records" },
      { id: "e3", from: "records", to: "approve" },
    ],
  });
}

function frontDeskTemplate(workspace: Workspace, catalog: Catalog): AutomationGraph {
  const channelId = pickProvider(workspace, ["twilio", "gmail"], "twilio");
  const calendarId = pickProvider(workspace, ["google-calendar", "calendly"], "google-calendar");
  const channel = providerLabel(catalog, channelId);
  const calendar = providerLabel(catalog, calendarId);
  const startLabel = channelId === "twilio" ? "Missed call" : `New ${channel}`;
  return stamp(workspace, {
    version: 1,
    id: "front-desk",
    name: "Missed-call booking",
    templateId: "front-desk",
    nodes: [
      {
        id: "start",
        kind: "trigger",
        label: startLabel,
        x: 24,
        y: 88,
        providerId: channelId,
        event: channelId === "twilio" ? "missed-call" : "message",
      },
      {
        id: "cal",
        kind: "tool",
        label: `Check ${calendar}`,
        x: 230,
        y: 80,
        providerId: calendarId,
        action: "check",
      },
      {
        id: "slot",
        kind: "condition",
        label: "Slot open?",
        x: 460,
        y: 64,
        whenField: "availability",
        whenEquals: "open",
      },
      {
        id: "draft",
        kind: "agent",
        label: "Offer a time",
        x: 680,
        y: 24,
        goal: "Offer the open slot in one or two sentences. Do not book or text until the owner approves.",
        stopWhen: "Stop after the offer is drafted.",
        modelProfile: "private",
        allowedToolIds: ["cal"],
      },
      {
        id: "approve",
        kind: "approval",
        label: "Wait to text",
        x: 920,
        y: 24,
      },
      {
        id: "booked",
        kind: "approval",
        label: "Ask the owner",
        x: 680,
        y: 200,
      },
    ],
    edges: [
      { id: "e1", from: "start", to: "cal" },
      { id: "e2", from: "cal", to: "slot" },
      { id: "e3", from: "slot", to: "draft", when: "yes" },
      { id: "e4", from: "draft", to: "approve" },
      { id: "e5", from: "slot", to: "booked", when: "no" },
    ],
  });
}

/** Starter graphs for inbox/agents services still staged on a plan. New plans no longer recommend those. */
export function templatesFor(workspace: Workspace, catalog: Catalog): AutomationGraph[] {
  const suggestion = suggestionFor(workspace.businessType, workspace.mode);
  const services = new Set([...suggestion.services, ...workspace.services]);
  const graphs: AutomationGraph[] = [];
  if (services.has("inbox-triage")) graphs.push(inboxTemplate(workspace, catalog));
  if (services.has("agentic-frontdesk")) graphs.push(frontDeskTemplate(workspace, catalog));
  return graphs;
}

export async function connectAutomationProvider(
  cwd: string,
  catalog: Catalog,
  body: unknown,
  options: PaletteBuildOptions = {},
): Promise<{ items: PaletteItem[]; providerId: string; state: "lit" | "dimmed"; message: string }> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  if (!isRecord(body)) throw new UserError("Connect request is empty.");
  const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
  const provider = findProvider(catalog, providerId);
  if (!provider) throw new UserError("That tool is not in the catalog.");

  let next: ConnectorState;
  let message: string;
  if (provider.auth.type === "oauth") {
    const existing = findConnector(workspace, providerId);
    if (existing?.status === "ready") {
      return {
        items: buildPalette(catalog, workspace, options), providerId, state: "lit",
        message: `${provider.label} is already connected.`,
      };
    }
    next = { providerId, status: "pending-oauth", fields: {}, formatOk: null };
    message = provider.auth.note;
  } else {
    const rawFields = body.fields;
    if (!isRecord(rawFields)) throw new UserError(`Enter the ${provider.label} details first.`);
    const fields: Record<string, string> = {};
    for (const field of provider.auth.fields) {
      const value = rawFields[field.id];
      if (typeof value !== "string" || value.trim() === "") {
        throw new UserError(`${field.label} is required.`);
      }
      fields[field.id] = value.trim();
    }
    const formatOk = fieldsFormatOk(provider, fields);
    if (formatOk === false) {
      const hinted = provider.auth.fields.find((field) => field.patternHint)?.patternHint;
      throw new UserError(
        hinted ? `${provider.label} does not match the usual shape (${hinted}).` : `${provider.label} does not match the usual shape.`,
      );
    }
    next = { providerId, status: "ready", fields, formatOk };
    message = `${provider.label} is on file.`;
  }

  const connectors = workspace.connectors.filter((entry) => entry.providerId !== providerId);
  connectors.push(next);
  workspace.connectors = connectors;
  workspace.updatedAt = new Date().toISOString();
  await saveWorkspace(cwd, workspace);
  const items = buildPalette(catalog, workspace, options);
  const item = items.find((entry) => entry.providerId === providerId);
  return {
    items,
    providerId,
    state: item?.state ?? "dimmed",
    message,
  };
}
