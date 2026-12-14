export type RagSourceKind = "files" | "sqlite";

export type RagSourceChoice = {
  kind: RagSourceKind;
  /** Directory of .md/.txt, or path to a .db file. */
  path: string;
  label: string;
  summary: string;
};

export const RAG_SOURCE_OPTIONS: ReadonlyArray<{
  value: RagSourceKind;
  label: string;
  hint: string;
  defaultPath: string;
}> = [
  {
    value: "files",
    label: "Sample files",
    hint: "Store policies in markdown — returns, shipping, gift cards, hours",
    defaultPath: "samples/rag",
  },
  {
    value: "sqlite",
    label: "Shoe-company database",
    hint: "SQLite sales data — customers, products, orders, and stores",
    defaultPath: "samples/shoe-company/shoe-company.db",
  },
];

export function parseRagSourceKind(raw: string | undefined): RagSourceKind | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "files" || normalized === "file" || normalized === "docs" || normalized === "md") {
    return "files";
  }
  if (
    normalized === "sqlite" ||
    normalized === "db" ||
    normalized === "database" ||
    normalized === "shoes" ||
    normalized === "shoe"
  ) {
    return "sqlite";
  }
  return undefined;
}

export function describeRagSource(kind: RagSourceKind, path: string): RagSourceChoice {
  const opt = RAG_SOURCE_OPTIONS.find((entry) => entry.value === kind)!;
  return {
    kind,
    path,
    label: opt.label,
    summary: opt.hint,
  };
}

export function defaultPathFor(kind: RagSourceKind): string {
  return RAG_SOURCE_OPTIONS.find((entry) => entry.value === kind)!.defaultPath;
}
