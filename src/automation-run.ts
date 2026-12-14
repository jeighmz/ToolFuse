import { findProvider } from "./catalog.js";
import { completeChat, type CompletionResult } from "./inference.js";
import { containsSecretLike } from "./redact.js";
import type { Catalog } from "./types.js";
import {
  isSideEffectAction,
  paletteGroupFor,
  parseAutomationGraph,
  type AutomationEdge,
  type AutomationGraph,
  type AutomationNode,
  type ModelProfile,
  type NodeKind,
} from "./automation.js";

export type TraceStep = {
  nodeId: string;
  kind: NodeKind;
  label: string;
  decision: string;
  detail: string;
  branch?: "yes" | "no";
  profileRequested?: ModelProfile;
  profileUsed?: ModelProfile;
};

export type DryRunResult = {
  trace: TraceStep[];
  summary: string;
};

export type DryRunChat = (input: {
  profile: ModelProfile;
  system: string;
  user: string;
}) => Promise<Pick<CompletionResult, "text" | "summary" | "profileRequested" | "profileUsed" | "note">>;

const SECRET_KEY = /key|token|secret|password|authorization/i;

function publicRecord(value: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    if (typeof entry === "string") {
      if (containsSecretLike(entry)) continue;
      out[key] = entry.slice(0, 240);
    } else if (typeof entry === "number" || typeof entry === "boolean") {
      out[key] = String(entry);
    }
  }
  return out;
}

function detailFrom(payload: Record<string, unknown>): string {
  const shown = publicRecord(payload);
  const text = JSON.stringify(shown);
  return text.length > 280 ? `${text.slice(0, 277)}...` : text;
}

function toolNames(graph: AutomationGraph, ids: readonly string[]): string {
  const labels = ids
    .map((id) => graph.nodes.find((node) => node.id === id)?.label)
    .filter((label): label is string => Boolean(label));
  return labels.length > 0 ? labels.join(", ") : "no tools";
}

/**
 * Walk a saved canvas without calling Mail, Call, or Payments.
 * Knowledge runs when a handler is provided. Agent nodes use the model profile.
 */
export async function dryRunGraph(options: {
  catalog: Catalog;
  graph: AutomationGraph | unknown;
  cwd?: string;
  chat?: DryRunChat;
  knowledge?: (kind: "rag" | "sql", question: string) => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<DryRunResult> {
  const graph = parseAutomationGraph(options.graph, options.catalog);
  const chat: DryRunChat =
    options.chat ??
    (async (input) => {
      if (!options.cwd) {
        return {
          text: "Draft placeholder: review the records, then send this yourself.",
          summary: "Draft placeholder: review the records, then send this yourself.",
          profileRequested: input.profile,
          profileUsed: "private",
          note:
            input.profile === "private"
              ? "Private model is not wired on this run."
              : `${input.profile === "fast" ? "Fast" : "Frontier"} was requested. This used a local placeholder.`,
        };
      }
      return completeChat({
        cwd: options.cwd,
        profile: input.profile,
        system: input.system,
        user: input.user,
        fetchImpl: options.fetchImpl,
      });
    });

  const incoming = new Map<string, number>();
  for (const node of graph.nodes) incoming.set(node.id, 0);
  for (const edge of graph.edges) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  const triggers = graph.nodes.filter((node) => node.kind === "trigger");
  const starts = triggers.length > 0 ? triggers : graph.nodes.filter((node) => (incoming.get(node.id) ?? 0) === 0);

  const trace: TraceStep[] = [];
  const seen = new Set<string>();
  const queue: Array<{ id: string; payload: Record<string, unknown> }> = starts.map((node) => ({
    id: node.id,
    payload: {},
  }));

  while (queue.length > 0 && trace.length < 32) {
    const current = queue.shift();
    if (!current || seen.has(current.id)) continue;
    seen.add(current.id);
    const node = graph.nodes.find((entry) => entry.id === current.id);
    if (!node) continue;
    const outcome = await runNode(graph, node, current.payload, { chat, knowledge: options.knowledge, catalog: options.catalog });
    trace.push(outcome.step);
    if (outcome.stop) continue;
    for (const next of outcome.next) queue.push(next);
  }

  const last = trace[trace.length - 1];
  return { trace, summary: last?.decision ?? "Nothing ran." };
}

async function runNode(
  graph: AutomationGraph,
  node: AutomationNode,
  payload: Record<string, unknown>,
  deps: {
    catalog: Catalog;
    chat: DryRunChat;
    knowledge?: (kind: "rag" | "sql", question: string) => Promise<string>;
  },
): Promise<{
  step: TraceStep;
  next: Array<{ id: string; payload: Record<string, unknown> }>;
  stop: boolean;
}> {
  const outs = graph.edges.filter((edge) => edge.from === node.id);
  if (node.kind === "trigger") {
    const nextPayload: Record<string, unknown> = {
      ...payload,
      event: node.event ?? "manual",
      from: "customer@example.com",
      text: "Can I come in Tuesday afternoon?",
    };
    return {
      stop: false,
      step: {
        nodeId: node.id,
        kind: node.kind,
        label: node.label,
        decision: `Started from ${node.label}.`,
        detail: detailFrom(nextPayload),
      },
      next: follow(outs, nextPayload),
    };
  }

  if (node.kind === "tool") {
    const provider = node.providerId ? findProvider(deps.catalog, node.providerId) : undefined;
    const group = provider ? paletteGroupFor(provider) : "records";
    const nextPayload: Record<string, unknown> = {
      ...payload,
      providerId: node.providerId,
      action: node.action,
    };
    let decision: string;
    if (isSideEffectAction(node.action)) {
      decision = `Would ${node.action} via ${node.label}. Nothing was sent.`;
      nextPayload.held = true;
    } else if (group === "calendar" || node.action === "check") {
      nextPayload.availability = "open";
      nextPayload.slot = "Tuesday 2:00pm";
      decision = `Would check ${node.label}. This dry run treated Tuesday 2:00pm as open and did not call the vendor.`;
    } else {
      decision = `Would ${node.action ?? "read"} ${node.label}. This dry run did not call the vendor.`;
    }
    return {
      stop: false,
      step: {
        nodeId: node.id,
        kind: node.kind,
        label: node.label,
        decision,
        detail: detailFrom(nextPayload),
      },
      next: follow(outs, nextPayload),
    };
  }

  if (node.kind === "knowledge") {
    const kind = node.knowledge ?? "rag";
    const question = typeof payload.text === "string" && payload.text.trim() ? payload.text : "What should the business say?";
    let answer = "";
    let decision: string;
    if (!deps.knowledge) {
      decision = `${node.label} is ready when the dashboard server is up.`;
      answer = "";
    } else {
      try {
        answer = await deps.knowledge(kind, question);
        decision = `${node.label} answered from ${kind === "sql" ? "tables" : "records"}.`;
      } catch (err) {
        const message = err instanceof Error && !containsSecretLike(err.message) ? err.message : "The knowledge step did not answer.";
        decision = `${node.label} did not answer. ${message}`;
      }
    }
    const nextPayload = { ...payload, records: answer };
    return {
      stop: false,
      step: {
        nodeId: node.id,
        kind: node.kind,
        label: node.label,
        decision,
        detail: answer ? answer.slice(0, 280) : detailFrom(nextPayload),
      },
      next: follow(outs, nextPayload),
    };
  }

  if (node.kind === "condition") {
    const field = node.whenField ?? "availability";
    const equals = node.whenEquals ?? "open";
    const actual = payload[field];
    const yes = String(actual ?? "") === equals;
    const branch = yes ? "yes" : "no";
    const chosen = outs.filter((edge) => edge.when === branch);
    const decision = yes
      ? `${node.label} matched, so the yes arrow runs.`
      : `${node.label} did not match, so the no arrow runs.`;
    const detail =
      chosen.length === 0 ? "No arrow leaves this branch." : `${field} is ${String(actual ?? "empty")}.`;
    return {
      stop: false,
      step: {
        nodeId: node.id,
        kind: node.kind,
        label: node.label,
        decision,
        detail,
        branch,
      },
      next: follow(chosen, payload),
    };
  }

  if (node.kind === "agent") {
    const profile = node.modelProfile ?? "private";
    const allowed = toolNames(graph, node.allowedToolIds ?? []);
    const system = [
      "You draft a short message for a small business owner to review.",
      `Goal: ${node.goal ?? "Draft the next message. Do not send it."}`,
      `Stop when: ${node.stopWhen ?? "Stop after one draft."}`,
      `Tools this agent may use: ${allowed}.`,
      "Write only the message the owner could send. No introduction.",
      "Do not claim you sent mail, placed a call, or charged a card.",
    ].join(" ");
    const user = detailFrom(payload);
    const reply = await deps.chat({ profile, system, user });
    const nextPayload = { ...payload, draft: reply.text };
    return {
      stop: false,
      step: {
        nodeId: node.id,
        kind: node.kind,
        label: node.label,
        decision: reply.note,
        detail: reply.summary,
        profileRequested: reply.profileRequested,
        profileUsed: reply.profileUsed,
      },
      next: follow(outs, nextPayload),
    };
  }

  const held = outs
    .map((edge) => graph.nodes.find((entry) => entry.id === edge.to)?.label)
    .filter((label): label is string => Boolean(label));
  const waiting = held.length > 0 ? ` Held until you approve: ${held.join(", ")}.` : "";
  return {
    stop: true,
    step: {
      nodeId: node.id,
      kind: "approval",
      label: node.label,
      decision: `Waiting at ${node.label} before anything is sent.${waiting}`,
      detail: detailFrom(payload),
    },
    next: [],
  };
}

function follow(
  edges: AutomationEdge[],
  payload: Record<string, unknown>,
): Array<{ id: string; payload: Record<string, unknown> }> {
  return edges.map((edge) => ({
    id: edge.to,
    payload: { ...payload, ...(edge.payload ?? {}) },
  }));
}
