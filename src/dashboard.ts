import { findProvider, findService } from "./catalog.js";
import { serviceGap } from "./plan.js";
import { businessLabel } from "./recommendations.js";
import { line } from "./text.js";
import type {
  Bundle,
  Catalog,
  ConnectorState,
  Service,
  Workspace,
} from "./types.js";

export type BundleNeedView = {
  label: string;
  status: "met" | "missing" | "waiting";
  detail: string;
};

export type BundleView = {
  id: string;
  label: string;
  useCase: string;
  hint: string;
  staged: boolean;
  ready: boolean;
  mark: "+" | "~" | "·";
  headline: string;
  needs: BundleNeedView[];
  services: Array<{ id: string; label: string; staged: boolean }>;
};

function needView(
  need: Service["needs"][number],
  connectors: readonly ConnectorState[],
  catalog: Catalog,
): BundleNeedView {
  const related = connectors.filter((connector) => need.anyOf.includes(connector.providerId));
  const ready = related.find((connector) => connector.status === "ready");
  if (ready) {
    const label = findProvider(catalog, ready.providerId)?.label ?? ready.providerId;
    return { label: need.label, status: "met", detail: `${label} is on file` };
  }
  const pending = related.find((connector) => connector.status === "pending-oauth");
  if (pending) {
    const label = findProvider(catalog, pending.providerId)?.label ?? pending.providerId;
    return { label: need.label, status: "waiting", detail: `${label} still needs sign-in` };
  }
  const skipped = related.find((connector) => connector.status === "skipped");
  if (skipped) {
    const label = findProvider(catalog, skipped.providerId)?.label ?? skipped.providerId;
    return { label: need.label, status: "waiting", detail: `${label} is on the plan without a key` };
  }
  const options = need.anyOf
    .map((id) => findProvider(catalog, id)?.label ?? id)
    .slice(0, 4)
    .join(" or ");
  return { label: need.label, status: "missing", detail: `add ${options}` };
}

function mergeNeeds(services: readonly Service[], connectors: readonly ConnectorState[], catalog: Catalog): BundleNeedView[] {
  const byLabel = new Map<string, BundleNeedView>();
  for (const service of services) {
    for (const need of service.needs) {
      const view = needView(need, connectors, catalog);
      const existing = byLabel.get(need.label);
      if (!existing) {
        byLabel.set(need.label, view);
        continue;
      }
      const rank = { met: 0, waiting: 1, missing: 2 } as const;
      if (rank[view.status] > rank[existing.status]) byLabel.set(need.label, view);
    }
  }
  return [...byLabel.values()];
}

export function assessBundle(bundle: Bundle, workspace: Workspace, catalog: Catalog): BundleView {
  const services = bundle.serviceIds
    .map((id) => findService(catalog, id))
    .filter((service): service is Service => Boolean(service));
  const stagedServices = services.filter((service) => workspace.services.includes(service.id));
  const staged = stagedServices.length > 0;
  const needs = mergeNeeds(staged ? stagedServices : services, workspace.connectors, catalog);
  const gaps = stagedServices
    .map((service) => serviceGap(service, workspace.connectors, catalog))
    .filter((gap): gap is string => Boolean(gap));
  const ready = staged && gaps.length === 0 && stagedServices.length === services.length;
  let mark: BundleView["mark"] = "·";
  let headline: string;
  if (!staged) {
    headline = "not on this business's plan";
  } else if (ready) {
    mark = "+";
    headline = "ready to stage";
  } else {
    mark = "~";
    const waiting = needs.filter((need) => need.status !== "met");
    headline =
      waiting.length === 0
        ? "waiting · finish the rest of this bundle"
        : `waiting · ${waiting.map((need) => need.detail).join("; ")}`;
  }
  return {
    id: bundle.id,
    label: bundle.label,
    useCase: bundle.useCase,
    hint: bundle.hint,
    staged,
    ready,
    mark,
    headline,
    needs,
    services: services.map((service) => ({
      id: service.id,
      label: service.label,
      staged: workspace.services.includes(service.id),
    })),
  };
}

export function assessDashboard(workspace: Workspace, catalog: Catalog): BundleView[] {
  return catalog.bundles.map((bundle) => assessBundle(bundle, workspace, catalog));
}

function needMark(status: BundleNeedView["status"]): string {
  if (status === "met") return "+";
  if (status === "waiting") return "~";
  return "!";
}

export function renderDashboard(workspace: Workspace, catalog: Catalog): string {
  const views = assessDashboard(workspace, catalog);
  const lines = [
    `${workspace.name} · ${businessLabel(workspace.businessType)}`,
    "Each bundle groups AI services by what they do for the business.",
    "",
  ];
  for (const view of views) {
    lines.push(`${view.mark}  ${view.useCase.padEnd(10)}  ${view.label}`);
    lines.push(`   ${view.hint}`);
    lines.push(`   ${view.headline}`);
    for (const service of view.services) {
      const tag = service.staged ? "on the plan" : "not on the plan";
      lines.push(line(" ", service.label, tag, 34));
    }
    if (view.staged) {
      for (const need of view.needs) {
        lines.push(line(needMark(need.status), need.label, need.detail, 34));
      }
    }
    lines.push("");
  }
  const ready = views.filter((view) => view.ready).length;
  const staged = views.filter((view) => view.staged).length;
  lines.push(`${ready} ready · ${staged} on the plan · ${views.length} bundles available`);
  lines.push("Run tfai test to check that the keys on file actually work.");
  return lines.join("\n");
}
