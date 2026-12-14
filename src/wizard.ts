import * as p from "@clack/prompts";
import { findProvider, loadCatalog, orderByRecommendation, providersInGroup } from "./catalog.js";
import { UserError } from "./errors.js";
import { catalogWarning, renderPlan } from "./plan.js";
import { BUSINESS_TYPES, businessLabel, databaseAlternativeNote, suggestionFor } from "./recommendations.js";
import { containsSecretLike } from "./redact.js";
import { ensureGitignore, loadRefresh, loadWorkspace, saveWorkspace } from "./store.js";
import type {
  BusinessType,
  Catalog,
  ConnectorState,
  FieldSpec,
  Provider,
  ProviderRefresh,
  RampMode,
  Workspace,
} from "./types.js";

const SKIP = "__skip__";

/**
 * Wizard software is data-ingest only (docs / tables for ETL + RAG).
 * Payments, CRM, calendar, messaging, and CMS stay out of the setup menus.
 */
const WIZARD_SOFTWARE_IDS = new Set(["notion", "airtable"]);
/** Inbox / agent services stay out of the wizard; RAG remains. */
const WIZARD_EXCLUDED_SERVICES = new Set(["agentic-frontdesk", "inbox-triage"]);

export function wizardSuggestion(
  businessType: BusinessType,
  mode: RampMode,
): ReturnType<typeof suggestionFor> {
  const suggestion = suggestionFor(businessType, mode);
  return {
    ...suggestion,
    software: suggestion.software.filter((id) => WIZARD_SOFTWARE_IDS.has(id)),
    services: suggestion.services.filter((id) => !WIZARD_EXCLUDED_SERVICES.has(id)),
  };
}

function assertTty(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new UserError("tfai needs an interactive terminal. Open Terminal and run it there.");
  }
}

function guard<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel("Stopped. Nothing was saved.");
    process.exit(0);
  }
  return value;
}

function validateField(field: FieldSpec, value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return "Enter a value.";
  if (trimmed.length > 4096) return "That is too long. Copy the key, not a whole file.";
  if (field.kind === "text" && (trimmed.startsWith("{") || trimmed.includes("\n") || containsSecretLike(trimmed))) {
    return "Enter a path or a single line, not the contents of a key file.";
  }
  return undefined;
}

function fieldsFormatOk(fields: readonly FieldSpec[], values: Record<string, string>): boolean | null {
  let sawPattern = false;
  for (const field of fields) {
    if (!field.pattern) continue;
    const value = values[field.id];
    if (value === undefined) continue;
    sawPattern = true;
    if (!new RegExp(field.pattern).test(value)) return false;
  }
  return sawPattern ? true : null;
}

function connectChoice(provider: Provider): { label: string; hint: string } {
  if (provider.auth.type !== "fields") return { label: "Paste a key", hint: provider.hint };
  if (provider.auth.fields.some((field) => field.id === "connectionString")) {
    return { label: "Paste the URL", hint: provider.hint };
  }
  if (provider.auth.fields.every((field) => field.kind === "text")) {
    return { label: "Enter the path", hint: provider.hint };
  }
  if (provider.auth.fields.length > 1) return { label: "Enter the details", hint: provider.hint };
  return { label: "Paste a key", hint: provider.hint };
}

function skipped(providerId: string): ConnectorState {
  return { providerId, status: "skipped", fields: {}, formatOk: null };
}

async function askOne(field: FieldSpec): Promise<string> {
  const validate = (value: string) => validateField(field, value);
  if (field.kind === "secret") {
    p.log.info(field.hint);
    const value = guard(
      await p.password({
        message: field.label,
        mask: "•",
        validate,
      }),
    );
    return value.trim();
  }
  if (field.hint) p.log.info(field.hint);
  const value = guard(
    await p.text({
      message: field.label,
      placeholder: field.patternHint,
      validate,
    }),
  );
  return value.trim();
}

async function askFields(provider: Provider, refresh: ProviderRefresh | undefined): Promise<ConnectorState> {
  if (provider.auth.type !== "fields") {
    throw new Error(`Internal error: ${provider.id} has no fields to paste.`);
  }
  p.log.message(`${provider.credentialHint}\n${provider.docsUrl}`);
  if (refresh?.status === "confirmed" && refresh.envNames.length > 0) {
    p.log.info(`Public docs currently name ${refresh.envNames.slice(0, 4).join(", ")}.`);
  } else if (refresh && refresh.status !== "confirmed") {
    p.log.warning(refresh.note);
  }

  const fields: Record<string, string> = {};
  for (const field of provider.auth.fields) {
    const value = await askOne(field);
    fields[field.id] = value;
    if (field.pattern && !new RegExp(field.pattern).test(value)) {
      const shape = field.patternHint ? ` Usual shape: ${field.patternHint}.` : "";
      p.log.warning(`${field.label} does not match the usual shape.${shape} Saved anyway.`);
    }
  }
  return {
    providerId: provider.id,
    status: "ready",
    fields,
    formatOk: fieldsFormatOk(provider.auth.fields, fields),
  };
}

async function resolveConnector(
  provider: Provider,
  previous: ConnectorState | undefined,
  refresh: ProviderRefresh | undefined,
): Promise<ConnectorState | null> {
  if (provider.auth.type === "oauth") {
    p.log.message(provider.auth.note);
    const choice = guard(
      await p.select({
        message: `Keep ${provider.label} on the plan?`,
        options: [
          { value: "keep" as const, label: "Keep it pending", hint: "browser sign-in comes later" },
          { value: "remove" as const, label: "Remove it", hint: "leave it off the plan" },
        ],
        initialValue: "keep" as const,
      }),
    );
    if (choice === "remove") return null;
    return { providerId: provider.id, status: "pending-oauth", fields: {}, formatOk: null };
  }

  if (previous?.status === "ready") {
    const choice = guard(
      await p.select({
        message: `${provider.label} already has a key on file.`,
        options: [
          { value: "keep" as const, label: "Keep it", hint: "leave the saved key" },
          { value: "replace" as const, label: "Replace it", hint: "paste a new value" },
          { value: "clear" as const, label: "Remove the key", hint: "stay on the plan without a key" },
        ],
        initialValue: "keep" as const,
      }),
    );
    if (choice === "keep") return previous;
    if (choice === "clear") return skipped(provider.id);
    return askFields(provider, refresh);
  }

  const paste = connectChoice(provider);
  const choice = guard(
    await p.select({
      message: `Connect ${provider.label} now?`,
      options: [
        { value: "paste" as const, label: paste.label, hint: paste.hint },
        { value: "skip" as const, label: "Skip for now", hint: "keep it on the plan" },
      ],
      initialValue: "paste" as const,
    }),
  );
  if (choice === "skip") return skipped(provider.id);
  return askFields(provider, refresh);
}

function listed<T extends string>(value: T | undefined, options: readonly { value: T }[]): T | undefined {
  if (value === undefined) return undefined;
  return options.some((option) => option.value === value) ? value : undefined;
}

export async function runWizard(cwd: string): Promise<void> {
  assertTty();
  const catalog = loadCatalog();
  const refresh = await loadRefresh(cwd);
  let baseline = await loadWorkspace(cwd);

  p.intro("ToolFuse");
  p.log.message("Connect a database and optional doc sources for ETL, queries, and RAG.");
  p.log.message("Keys stay in .tfai/ on this machine. Press Ctrl+C anytime — nothing is written until you save.");
  const warning = catalogWarning(refresh);
  if (warning) p.log.warning(warning);

  if (baseline) {
    p.log.info(`${baseline.name} is already on file.`);
    const choice = guard(
      await p.select({
        message: "What do you want to do?",
        options: [
          { value: "update" as const, label: "Update the plan", hint: "keeps saved keys unless you replace them" },
          { value: "plan" as const, label: "Show the plan", hint: "change nothing" },
          { value: "restart" as const, label: "Start over", hint: "the old plan stays until you save a new one" },
        ],
      }),
    );
    if (choice === "plan") {
      p.note(renderPlan(baseline, catalog, refresh), "Plan");
      p.outro("Run tfai again when you want to change it.");
      return;
    }
    if (choice === "restart") {
      const ok = guard(
        await p.confirm({
          message: "Start a new plan? The current one is kept if you stop halfway.",
          initialValue: false,
        }),
      );
      if (!ok) {
        p.outro("Kept the current plan.");
        return;
      }
      baseline = null;
    }
  }

  const mode = baseline ? baseline.mode : await askMode();
  const name = await askName(baseline?.name);
  const businessType = await askBusiness(baseline?.businessType);
  const suggestion = wizardSuggestion(businessType, mode);
  const firstRun = baseline === null;
  if (firstRun && mode === "quick") {
    const tools = suggestion.software
      .map((id) => findProvider(catalog, id)?.label)
      .filter((label): label is string => Boolean(label));
    const database = findProvider(catalog, suggestion.database)?.label ?? suggestion.database;
    p.log.info(
      tools.length > 0
        ? `Suggested for ${businessLabel(businessType).toLowerCase()}: ${database}, plus ${tools.join(", ")}. Change anything that does not fit.`
        : `Suggested database: ${database}. Add the tools this business actually uses.`,
    );
    const altNote = databaseAlternativeNote(suggestion);
    if (altNote) p.log.info(altNote);
  }

  const refreshById = new Map((refresh?.results ?? []).map((result) => [result.providerId, result]));
  const previous = new Map((baseline?.connectors ?? []).map((connector) => [connector.providerId, connector]));
  const connectors: ConnectorState[] = [];

  p.log.step("Database");
  const databaseOptions = databaseChoices(catalog, suggestion.database, mode, firstRun);
  const savedDatabase = baseline?.connectors.find(
    (connector) => findProvider(catalog, connector.providerId)?.group === "database",
  );
  const databaseId = guard(
    await p.select({
      message: "Where do the records live?",
      options: databaseOptions,
      initialValue: listed(savedDatabase?.providerId ?? (firstRun && mode === "quick" ? suggestion.database : undefined), databaseOptions),
      maxItems: 12,
    }),
  );
  if (databaseId !== SKIP) {
    const provider = findProvider(catalog, databaseId);
    if (!provider) throw new UserError(`Unknown database "${databaseId}".`);
    const connector = await resolveConnector(provider, previous.get(provider.id), refreshById.get(provider.id));
    if (connector) connectors.push(connector);
  }

  p.log.step("Data sources");
  const softwareOptions = softwareChoices(catalog, suggestion.software, mode, firstRun);
  const savedSoftware = (baseline?.connectors ?? [])
    .map((connector) => connector.providerId)
    .filter((id) => WIZARD_SOFTWARE_IDS.has(id));
  const initialSoftware = firstRun && mode === "quick" ? [...suggestion.software] : savedSoftware;
  const selected = guard(
    await p.multiselect({
      message: "Which doc or table sources should we connect?",
      options: softwareOptions,
      initialValues: initialSoftware.filter((id) => softwareOptions.some((option) => option.value === id)),
      required: false,
      maxItems: 8,
    }),
  );
  const selectedSet = new Set(selected);
  const ordered = softwareOptions.map((option) => option.value).filter((id) => selectedSet.has(id));
  for (let index = 0; index < ordered.length; index += 1) {
    const id = ordered[index];
    if (!id) continue;
    const provider = findProvider(catalog, id);
    if (!provider) continue;
    p.log.step(`${provider.label} · ${index + 1} of ${ordered.length}`);
    const connector = await resolveConnector(provider, previous.get(provider.id), refreshById.get(provider.id));
    if (connector) connectors.push(connector);
  }

  p.log.step("AI services");
  p.log.message("Adding a service puts it on the plan. It does not go live until a later step.");
  const serviceOptions = serviceChoices(catalog, suggestion.services, mode, firstRun);
  const initialServices = firstRun && mode === "quick" ? [...suggestion.services] : (baseline?.services ?? []);
  const services = guard(
    await p.multiselect({
      message: "Which AI services should we add?",
      options: serviceOptions,
      initialValues: initialServices.filter((id) => serviceOptions.some((option) => option.value === id)),
      required: false,
    }),
  );

  const now = new Date().toISOString();
  const draft: Workspace = {
    version: 1,
    name,
    businessType,
    mode,
    createdAt: baseline?.createdAt ?? now,
    updatedAt: now,
    catalogVersion: catalog.version,
    connectors,
    services: [...services],
  };
  const kept = new Set(connectors.map((connector) => connector.providerId));
  const dropped = (baseline?.connectors ?? []).filter(
    (connector) => connector.status === "ready" && !kept.has(connector.providerId),
  );
  if (dropped.length > 0) {
    const names = dropped.map((connector) => findProvider(catalog, connector.providerId)?.label ?? connector.providerId);
    p.log.warning(`Saving drops the saved key for ${names.join(", ")}.`);
  }
  p.note(renderPlan(draft, catalog, refresh), "Plan");
  const save = guard(
    await p.confirm({
      message: "Save this plan on this machine?",
      initialValue: true,
    }),
  );
  if (!save) {
    p.outro("Nothing saved.");
    return;
  }
  await saveWorkspace(cwd, draft);
  const ignored = await ensureGitignore(cwd);
  if (ignored) p.log.success("Added .tfai/ to .gitignore so keys are not committed.");
  p.outro("Saved. Nothing is live yet. Run tfai plan to review, or tfai test to check keys.");
}

async function askMode(): Promise<RampMode> {
  return guard(
    await p.select({
      message: "How do you want to start?",
      options: [
        { value: "quick" as const, label: "Quick start", hint: "a suggested stack for this kind of business" },
        { value: "custom" as const, label: "Custom", hint: "nothing is preselected" },
      ],
      initialValue: "quick" as const,
    }),
  );
}

async function askName(current: string | undefined): Promise<string> {
  p.log.step("Business");
  const name = guard(
    await p.text({
      message: "Business name",
      placeholder: "Northside Dental",
      initialValue: current,
      validate: (value) => {
        const trimmed = value.trim();
        if (!trimmed) return "Enter the business name.";
        if (trimmed.length > 80) return "Use 80 characters or fewer.";
        return undefined;
      },
    }),
  );
  return name.trim();
}

async function askBusiness(current: BusinessType | undefined): Promise<BusinessType> {
  return guard(
    await p.select({
      message: "What kind of business is this?",
      options: BUSINESS_TYPES.map((entry) => ({ value: entry.value, label: entry.label, hint: entry.hint })),
      initialValue: current,
    }),
  );
}

function databaseChoices(catalog: Catalog, recommended: string, mode: RampMode, firstRun: boolean) {
  const providers = orderByRecommendation(
    providersInGroup(catalog, "database"),
    firstRun && mode === "quick" ? [recommended] : [],
  );
  return [
    ...providers.map((provider) => ({
      value: provider.id,
      label: provider.label,
      hint:
        firstRun && mode === "quick" && provider.id === recommended
          ? `${provider.hint} · suggested`
          : provider.hint,
    })),
    { value: SKIP, label: "Skip for now", hint: "choose a database later" },
  ];
}

export function softwareChoices(catalog: Catalog, recommended: readonly string[], mode: RampMode, firstRun: boolean) {
  const suggested = new Set(
    (firstRun && mode === "quick" ? recommended : []).filter((id) => WIZARD_SOFTWARE_IDS.has(id)),
  );
  const providers = orderByRecommendation(providersInGroup(catalog, "software"), [...suggested]).filter((provider) =>
    WIZARD_SOFTWARE_IDS.has(provider.id),
  );
  return providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
    hint: suggested.has(provider.id) ? `${provider.hint} · suggested` : provider.hint,
  }));
}

export function serviceChoices(catalog: Catalog, recommended: readonly string[], mode: RampMode, firstRun: boolean) {
  const suggested = new Set(firstRun && mode === "quick" ? recommended : []);
  const rank = new Map([...suggested].map((id, index) => [id, index]));
  return [...catalog.services]
    .filter((service) => !WIZARD_EXCLUDED_SERVICES.has(service.id))
    .sort((a, b) => (rank.get(a.id) ?? 1000) - (rank.get(b.id) ?? 1000))
    .map((service) => ({
      value: service.id,
      label: service.label,
      hint: suggested.has(service.id) ? `${service.hint} · suggested` : service.hint,
    }));
}
