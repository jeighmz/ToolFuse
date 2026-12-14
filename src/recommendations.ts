import type { BusinessType, RampMode } from "./types.js";

export const BUSINESS_TYPES: ReadonlyArray<{
  value: BusinessType;
  label: string;
  hint: string;
}> = [
  { value: "local-service", label: "Local service", hint: "salon, clinic, trades" },
  { value: "professional", label: "Professional services", hint: "agency, accountant, law" },
  { value: "retail", label: "Retail and ecommerce", hint: "shop, catalog, orders" },
  { value: "hospitality", label: "Restaurant and hospitality", hint: "covers, guests, bookings" },
  { value: "other", label: "Something else", hint: "pick the stack yourself" },
];

export type StackSuggestion = {
  database: string;
  databaseAlternatives: readonly string[];
  software: readonly string[];
  services: readonly string[];
};

/** Hosted structured-data connectors, besides the local SQLite file. */
export const STRUCTURED_DATABASES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "postgres", label: "PostgreSQL" },
  { id: "mongodb", label: "MongoDB" },
  { id: "cosmos", label: "Azure Cosmos DB" },
  { id: "firestore", label: "Google Cloud Firestore" },
  { id: "mysql", label: "MySQL" },
];

export const STRUCTURED_SPREADSHEETS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "excel", label: "Excel" },
  { id: "sheets", label: "Google Sheets" },
];

const DATABASE_LABELS: Record<string, string> = {
  ...Object.fromEntries(STRUCTURED_DATABASES.map((entry) => [entry.id, entry.label])),
  ...Object.fromEntries(STRUCTURED_SPREADSHEETS.map((entry) => [entry.id, entry.label])),
  sqlite: "SQLite",
  supabase: "Supabase",
};

export const RECOMMENDATIONS: Record<BusinessType, StackSuggestion> = {
  "local-service": {
    database: "postgres",
    databaseAlternatives: ["mysql", "sheets"],
    software: ["google-calendar", "twilio", "stripe", "quickbooks"],
    services: ["agentic-frontdesk", "rag"],
  },
  professional: {
    database: "postgres",
    databaseAlternatives: ["sheets", "excel"],
    software: ["gmail", "google-calendar", "hubspot", "quickbooks"],
    services: ["inbox-triage", "agentic-frontdesk", "rag"],
  },
  retail: {
    database: "postgres",
    databaseAlternatives: ["mysql", "sheets"],
    software: ["shopify", "stripe", "gmail"],
    services: ["rag", "inbox-triage"],
  },
  hospitality: {
    database: "postgres",
    databaseAlternatives: ["excel", "mysql"],
    software: ["square", "google-calendar", "twilio"],
    services: ["agentic-frontdesk"],
  },
  other: {
    database: "postgres",
    databaseAlternatives: ["excel", "sheets"],
    software: [],
    services: [],
  },
};

export function businessLabel(type: BusinessType): string {
  return BUSINESS_TYPES.find((entry) => entry.value === type)?.label ?? type;
}

export function databaseAlternativeNote(suggestion: StackSuggestion): string | null {
  if (suggestion.databaseAlternatives.length === 0) return null;
  const labels = suggestion.databaseAlternatives.map((id) => DATABASE_LABELS[id] ?? id);
  return `Also connects to ${labels.join(", ")}.`;
}

export function suggestionFor(type: BusinessType, mode: RampMode): StackSuggestion {
  if (mode === "custom") {
    return { database: "postgres", databaseAlternatives: [], software: [], services: [] };
  }
  return RECOMMENDATIONS[type];
}
