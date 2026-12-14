export type FieldSpec = {
  id: string;
  label: string;
  kind: "secret" | "text";
  hint: string;
  pattern?: string;
  patternHint?: string;
};

export type AuthSpec =
  | { type: "oauth"; note: string }
  | { type: "fields"; fields: FieldSpec[] };

export type Provider = {
  id: string;
  label: string;
  hint: string;
  group: "database" | "software";
  docsUrl: string;
  credentialHint: string;
  docMarkers: string[];
  auth: AuthSpec;
};

export type ServiceNeed = {
  label: string;
  anyOf: string[];
};

export type Service = {
  id: string;
  label: string;
  hint: string;
  needs: ServiceNeed[];
};

export type Bundle = {
  id: string;
  label: string;
  useCase: string;
  hint: string;
  serviceIds: string[];
};

export type Catalog = {
  version: number;
  providers: Provider[];
  services: Service[];
  bundles: Bundle[];
};

export type BusinessType =
  | "local-service"
  | "professional"
  | "retail"
  | "hospitality"
  | "other";

export type RampMode = "quick" | "custom";

export type ConnectorStatus = "ready" | "skipped" | "pending-oauth";

export type ConnectorState = {
  providerId: string;
  status: ConnectorStatus;
  fields: Record<string, string>;
  formatOk: boolean | null;
};

export type Workspace = {
  version: 1;
  name: string;
  businessType: BusinessType;
  mode: RampMode;
  createdAt: string;
  updatedAt: string;
  catalogVersion: number;
  connectors: ConnectorState[];
  services: string[];
};

export type RefreshStatus = "confirmed" | "drift" | "inconclusive" | "unreachable";

export type ProviderRefresh = {
  providerId: string;
  url: string;
  fetchedAt: string;
  status: RefreshStatus;
  httpStatus: number | null;
  title: string | null;
  missingMarkers: string[];
  envNames: string[];
  schemes: string[];
  note: string;
};

export type RefreshReport = {
  version: 1;
  refreshedAt: string;
  results: ProviderRefresh[];
};

export type CheckOutcome = "pass" | "fail" | "skip" | "pending";

export type ConnectorCheck = {
  providerId: string;
  label: string;
  outcome: CheckOutcome;
  summary: string;
  detail: string;
  checkedAt: string;
};

export type ServiceCheck = {
  serviceId: string;
  label: string;
  outcome: CheckOutcome;
  summary: string;
  detail: string;
  checkedAt: string;
};

export type TestReport = {
  version: 1;
  businessName: string;
  testedAt: string;
  connectors: ConnectorCheck[];
  services: ServiceCheck[];
  passed: number;
  failed: number;
  skipped: number;
  pending: number;
};
