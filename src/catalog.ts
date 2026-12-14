import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AuthSpec, Bundle, Catalog, FieldSpec, Provider, Service, ServiceNeed } from "./types.js";

function catalogFile(name: string): string {
  return fileURLToPath(new URL(`../catalog/${name}`, import.meta.url));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectString(value: unknown, ctx: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${ctx} must be a non-empty string.`);
  }
  return value;
}

function expectStringList(value: unknown, ctx: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${ctx} must list at least one value.`);
  }
  return value.map((entry, index) => expectString(entry, `${ctx}[${index}]`));
}

function parseField(value: unknown, ctx: string): FieldSpec {
  if (!isRecord(value)) throw new Error(`${ctx} must be an object.`);
  const kind = value.kind;
  if (kind !== "secret" && kind !== "text") {
    throw new Error(`${ctx} kind must be secret or text.`);
  }
  const field: FieldSpec = {
    id: expectString(value.id, `${ctx} id`),
    label: expectString(value.label, `${ctx} label`),
    kind,
    hint: expectString(value.hint, `${ctx} hint`),
  };
  if (value.pattern !== undefined) {
    field.pattern = expectString(value.pattern, `${ctx} pattern`);
    try {
      new RegExp(field.pattern);
    } catch {
      throw new Error(`${ctx} pattern is not a valid regular expression.`);
    }
  }
  if (value.patternHint !== undefined) {
    field.patternHint = expectString(value.patternHint, `${ctx} patternHint`);
  }
  return field;
}

function parseAuth(value: unknown, ctx: string): AuthSpec {
  if (!isRecord(value)) throw new Error(`${ctx} must be an object.`);
  if (value.type === "oauth") {
    return { type: "oauth", note: expectString(value.note, `${ctx} note`) };
  }
  if (value.type !== "fields") throw new Error(`${ctx} type must be oauth or fields.`);
  if (!Array.isArray(value.fields) || value.fields.length === 0) {
    throw new Error(`${ctx} must include fields.`);
  }
  const fields = value.fields.map((field, index) => parseField(field, `${ctx} field ${index}`));
  const ids = new Set<string>();
  for (const field of fields) {
    if (ids.has(field.id)) throw new Error(`${ctx} repeats field ${field.id}.`);
    ids.add(field.id);
  }
  return { type: "fields", fields };
}

function parseProvider(value: unknown, index: number): Provider {
  const ctx = `Provider ${index}`;
  if (!isRecord(value)) throw new Error(`${ctx} must be an object.`);
  const group = value.group;
  if (group !== "database" && group !== "software") {
    throw new Error(`${ctx} group must be database or software.`);
  }
  const docsUrl = expectString(value.docsUrl, `${ctx} docsUrl`);
  if (!docsUrl.startsWith("https://")) {
    throw new Error(`${ctx} docsUrl must be an https URL.`);
  }
  return {
    id: expectString(value.id, `${ctx} id`),
    label: expectString(value.label, `${ctx} label`),
    hint: expectString(value.hint, `${ctx} hint`),
    group,
    docsUrl,
    credentialHint: expectString(value.credentialHint, `${ctx} credentialHint`),
    docMarkers: expectStringList(value.docMarkers, `${ctx} docMarkers`),
    auth: parseAuth(value.auth, `${ctx} auth`),
  };
}

function parseNeed(value: unknown, ctx: string): ServiceNeed {
  if (!isRecord(value)) throw new Error(`${ctx} must be an object.`);
  return {
    label: expectString(value.label, `${ctx} label`),
    anyOf: expectStringList(value.anyOf, `${ctx} anyOf`),
  };
}

function parseService(value: unknown, index: number): Service {
  const ctx = `Service ${index}`;
  if (!isRecord(value)) throw new Error(`${ctx} must be an object.`);
  if (!Array.isArray(value.needs) || value.needs.length === 0) {
    throw new Error(`${ctx} must list what it needs.`);
  }
  return {
    id: expectString(value.id, `${ctx} id`),
    label: expectString(value.label, `${ctx} label`),
    hint: expectString(value.hint, `${ctx} hint`),
    needs: value.needs.map((need, needIndex) => parseNeed(need, `${ctx} need ${needIndex}`)),
  };
}

function parseBundle(value: unknown, index: number): Bundle {
  const ctx = `Bundle ${index}`;
  if (!isRecord(value)) throw new Error(`${ctx} must be an object.`);
  return {
    id: expectString(value.id, `${ctx} id`),
    label: expectString(value.label, `${ctx} label`),
    useCase: expectString(value.useCase, `${ctx} useCase`),
    hint: expectString(value.hint, `${ctx} hint`),
    serviceIds: expectStringList(value.serviceIds, `${ctx} serviceIds`),
  };
}

function uniqueIds(ids: string[], label: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`${label} repeats ${id}.`);
    seen.add(id);
  }
}

export function loadCatalog(): Catalog {
  const providersRaw = JSON.parse(readFileSync(catalogFile("providers.json"), "utf8")) as unknown;
  const servicesRaw = JSON.parse(readFileSync(catalogFile("services.json"), "utf8")) as unknown;
  const bundlesRaw = JSON.parse(readFileSync(catalogFile("bundles.json"), "utf8")) as unknown;
  if (!isRecord(providersRaw) || !Array.isArray(providersRaw.providers)) {
    throw new Error("catalog/providers.json is missing providers.");
  }
  if (!isRecord(servicesRaw) || !Array.isArray(servicesRaw.services)) {
    throw new Error("catalog/services.json is missing services.");
  }
  if (!isRecord(bundlesRaw) || !Array.isArray(bundlesRaw.bundles)) {
    throw new Error("catalog/bundles.json is missing bundles.");
  }
  const version = providersRaw.version;
  if (typeof version !== "number") throw new Error("catalog/providers.json is missing a version.");
  const providers = providersRaw.providers.map((provider, index) => parseProvider(provider, index));
  const services = servicesRaw.services.map((service, index) => parseService(service, index));
  const bundles = bundlesRaw.bundles.map((bundle, index) => parseBundle(bundle, index));
  uniqueIds(
    providers.map((provider) => provider.id),
    "Provider",
  );
  uniqueIds(
    services.map((service) => service.id),
    "Service",
  );
  uniqueIds(
    bundles.map((bundle) => bundle.id),
    "Bundle",
  );
  const providerIds = new Set(providers.map((provider) => provider.id));
  const serviceIds = new Set(services.map((service) => service.id));
  for (const service of services) {
    for (const need of service.needs) {
      for (const id of need.anyOf) {
        if (!providerIds.has(id)) {
          throw new Error(`Service ${service.id} references unknown provider ${id}.`);
        }
      }
    }
  }
  for (const bundle of bundles) {
    for (const serviceId of bundle.serviceIds) {
      if (!serviceIds.has(serviceId)) {
        throw new Error(`Bundle ${bundle.id} references unknown service ${serviceId}.`);
      }
    }
  }
  return { version, providers, services, bundles };
}

export function findBundle(catalog: Catalog, id: string): Bundle | undefined {
  return catalog.bundles.find((bundle) => bundle.id === id);
}

export function findProvider(catalog: Catalog, id: string): Provider | undefined {
  return catalog.providers.find((provider) => provider.id === id);
}

export function findService(catalog: Catalog, id: string): Service | undefined {
  return catalog.services.find((service) => service.id === id);
}

export function providersInGroup(catalog: Catalog, group: Provider["group"]): Provider[] {
  return catalog.providers.filter((provider) => provider.group === group);
}

export function orderByRecommendation(providers: readonly Provider[], recommended: readonly string[]): Provider[] {
  const rank = new Map(recommended.map((id, index) => [id, index]));
  return [...providers].sort((a, b) => {
    const ar = rank.get(a.id) ?? 1000;
    const br = rank.get(b.id) ?? 1000;
    if (ar !== br) return ar - br;
    return a.label.localeCompare(b.label);
  });
}

export function authSummary(provider: Provider): string {
  if (provider.id === "gmail") return "Google sign-in · read-only";
  if (provider.auth.type === "oauth") return "OAuth sign-in · later phase";
  const fields = provider.auth.fields;
  if (fields.some((field) => field.id === "connectionString")) return "connection URL";
  if (fields.every((field) => field.kind === "text")) return "a path on this machine";
  if (fields.length > 1) return `${fields.length} values you already have`;
  return "a key you already have";
}
