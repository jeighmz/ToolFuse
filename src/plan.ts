import { findProvider, findService, providersInGroup, authSummary } from "./catalog.js";
import { businessLabel } from "./recommendations.js";
import { formatWhen, line } from "./text.js";
import type {
  Catalog,
  ConnectorState,
  Provider,
  RefreshReport,
  Service,
  Workspace,
} from "./types.js";

export type AssessedConnector = {
  providerId: string;
  label: string;
  group: Provider["group"];
  mark: "+" | "~" | "!";
  detail: string;
};

export type AssessedService = {
  id: string;
  label: string;
  mark: "+" | "~";
  detail: string;
};

export type Assessment = {
  connectors: AssessedConnector[];
  services: AssessedService[];
  readyServices: number;
  waitingServices: number;
};

function providerLabel(catalog: Catalog, providerId: string): string {
  return findProvider(catalog, providerId)?.label ?? providerId;
}

/** True when a tool needs a cloud secret or OAuth — not local file paths like SQLite. */
export function providerRequiresCloudCredential(provider: Provider | undefined): boolean {
  if (!provider) return true;
  if (provider.auth.type === "oauth") return true;
  return provider.auth.fields.some((field) => field.kind === "secret");
}

/** Local tools (SQLite today; Ollama-style later) that satisfy a need without an API key. */
export function isLocalNoKeyProvider(providerId: string, catalog: Catalog): boolean {
  return !providerRequiresCloudCredential(findProvider(catalog, providerId));
}

function connectorView(connector: ConnectorState, catalog: Catalog): AssessedConnector {
  const provider = findProvider(catalog, connector.providerId);
  const label = provider?.label ?? connector.providerId;
  const group = provider?.group ?? "software";
  if (!provider) {
    return { providerId: connector.providerId, label, group, mark: "!", detail: "no longer on the list" };
  }
  if (provider.id === "gmail") {
    return connector.status === "ready"
      ? { providerId: provider.id, label, group, mark: "+", detail: "connected · read-only" }
      : { providerId: provider.id, label, group, mark: "~", detail: "sign in from tfai or tfai dashboard" };
  }
  if (connector.status === "pending-oauth") {
    return { providerId: connector.providerId, label, group, mark: "~", detail: "sign-in later" };
  }
  if (connector.status === "skipped") {
    const detail = providerRequiresCloudCredential(provider)
      ? "on the plan · no key yet"
      : "on the plan · local (no API key)";
    return { providerId: connector.providerId, label, group, mark: "~", detail };
  }
  if (connector.formatOk === false) {
    return { providerId: connector.providerId, label, group, mark: "!", detail: "key on file · format looks off" };
  }
  return {
    providerId: connector.providerId,
    label,
    group,
    mark: "+",
    detail: providerRequiresCloudCredential(provider) ? "key on file" : "path on file",
  };
}

export function serviceGap(service: Service, connectors: readonly ConnectorState[], catalog: Catalog): string | null {
  const gaps: string[] = [];
  for (const need of service.needs) {
    const related = connectors.filter((connector) => need.anyOf.includes(connector.providerId));
    if (related.some((connector) => connector.status === "ready")) continue;
    // Local data sources (e.g. SQLite) do not need a cloud API key to count as available.
    if (related.some((connector) => isLocalNoKeyProvider(connector.providerId, catalog))) continue;
    const pending = related.find((connector) => connector.status === "pending-oauth");
    if (pending) {
      gaps.push(`${providerLabel(catalog, pending.providerId)} sign-in`);
      continue;
    }
    const skipped = related.find((connector) => connector.status === "skipped");
    if (skipped) {
      gaps.push(`${providerLabel(catalog, skipped.providerId)} key`);
      continue;
    }
    gaps.push(need.label);
  }
  if (gaps.length === 0) return null;
  return gaps.join("; ");
}

export function assess(workspace: Workspace, catalog: Catalog): Assessment {
  const connectors = [...workspace.connectors]
    .map((connector) => connectorView(connector, catalog))
    .sort((a, b) => {
      if (a.group !== b.group) return a.group === "database" ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  const services: AssessedService[] = [];
  for (const serviceId of workspace.services) {
    const service = findService(catalog, serviceId);
    if (!service) {
      services.push({ id: serviceId, label: serviceId, mark: "~", detail: "no longer on the list" });
      continue;
    }
    const gap = serviceGap(service, workspace.connectors, catalog);
    services.push({
      id: service.id,
      label: service.label,
      mark: gap ? "~" : "+",
      detail: gap ? `waiting · ${gap}` : "ready to stage",
    });
  }
  return {
    connectors,
    services,
    readyServices: services.filter((service) => service.mark === "+").length,
    waitingServices: services.filter((service) => service.mark === "~").length,
  };
}

function catalogLines(refresh: RefreshReport | null): string[] {
  if (!refresh) return ["   not checked yet · tfai catalog refresh"];
  const confirmed = refresh.results.filter((result) => result.status === "confirmed").length;
  const drift = refresh.results.filter((result) => result.status === "drift");
  const unreachable = refresh.results.filter((result) => result.status === "unreachable").length;
  const lines = [
    `   ${formatWhen(refresh.refreshedAt)} · ${confirmed} confirmed · ${drift.length} drift · ${unreachable} unreachable`,
  ];
  if (drift.length > 0) {
    const names = drift.slice(0, 5).map((result) => result.providerId);
    const extra = drift.length > 5 ? ` +${drift.length - 5}` : "";
    lines.push(`   drift · ${names.join(", ")}${extra}`);
  }
  return lines;
}

export function catalogWarning(refresh: RefreshReport | null): string | null {
  if (!refresh) return null;
  const drift = refresh.results.filter((result) => result.status === "drift").map((result) => result.providerId);
  const down = refresh.results
    .filter((result) => result.status === "unreachable")
    .map((result) => result.providerId);
  if (drift.length === 0 && down.length === 0) return null;
  const parts: string[] = [];
  if (drift.length > 0) parts.push(`drift: ${drift.length > 4 ? `${drift.length} providers` : drift.join(", ")}`);
  if (down.length > 0) {
    parts.push(`unreachable: ${down.length > 4 ? `${down.length} providers` : down.join(", ")}`);
  }
  return `Catalog check from ${formatWhen(refresh.refreshedAt)} · ${parts.join(" · ")}`;
}

export function renderPlan(workspace: Workspace, catalog: Catalog, refresh: RefreshReport | null): string {
  const assessment = assess(workspace, catalog);
  const lines = [`${workspace.name} · ${businessLabel(workspace.businessType)}`, "", "Database"];
  const databases = assessment.connectors.filter((connector) => connector.group === "database");
  if (databases.length === 0) lines.push(line("~", "none", "not chosen", 22));
  for (const connector of databases) {
    lines.push(line(connector.mark, connector.label, connector.detail, 22));
  }
  lines.push("", "Software");
  const software = assessment.connectors.filter((connector) => connector.group === "software");
  if (software.length === 0) lines.push(line("~", "none", "not chosen", 22));
  for (const connector of software) {
    lines.push(line(connector.mark, connector.label, connector.detail, 22));
  }
  lines.push("", "Services");
  if (assessment.services.length === 0) lines.push(line("~", "none", "not chosen", 32));
  for (const service of assessment.services) {
    lines.push(line(service.mark, service.label, service.detail, 32));
  }
  lines.push("", "Catalog", ...catalogLines(refresh), "", "Nothing is live yet. A later step will verify each key.");
  return lines.join("\n");
}

export function renderCatalog(catalog: Catalog): string {
  const lines = ["Databases"];
  for (const provider of providersInGroup(catalog, "database")) {
    lines.push(line(" ", provider.label, `${authSummary(provider)} · ${provider.hint}`, 20));
  }
  lines.push("", "Software");
  for (const provider of providersInGroup(catalog, "software")) {
    lines.push(line(" ", provider.label, `${authSummary(provider)} · ${provider.hint}`, 20));
  }
  lines.push("", "Services");
  for (const service of catalog.services) {
    lines.push(line(" ", service.label, service.hint, 32));
  }
  return lines.join("\n");
}

const REFRESH_MARK = {
  confirmed: "+",
  drift: "~",
  inconclusive: "?",
  unreachable: "!",
} as const;

export function renderRefresh(report: RefreshReport): string {
  const lines = ["Public docs only — no sign-in, no secret values.", ""];
  for (const result of report.results) {
    lines.push(line(REFRESH_MARK[result.status], result.providerId, result.note, 20));
  }
  const confirmed = report.results.filter((result) => result.status === "confirmed").length;
  const drift = report.results.filter((result) => result.status === "drift").length;
  const inconclusive = report.results.filter((result) => result.status === "inconclusive").length;
  const unreachable = report.results.filter((result) => result.status === "unreachable").length;
  lines.push(
    "",
    `${formatWhen(report.refreshedAt)} · ${confirmed} confirmed · ${drift} drift · ${inconclusive} inconclusive · ${unreachable} unreachable`,
  );
  return lines.join("\n");
}
