import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { UserError } from "./errors.js";
import { assertSafeCwd } from "./store.js";
import {
  localVectorStoreInfo,
  publicInfoForElasticsearch,
  publicInfoForPinecone,
  publicInfoForWeaviate,
  type ElasticsearchAuthConfig,
  type ElasticsearchStoreConfig,
  type PineconeStoreConfig,
  type VectorStoreFile,
  type VectorStoreKind,
  type VectorStorePublicInfo,
  type WeaviateStoreConfig,
} from "./vector-store.js";

export {
  publicInfoForElasticsearch,
  publicInfoForPinecone,
  publicInfoForWeaviate,
} from "./vector-store.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function vectorStoreConfigPath(cwd: string): string {
  return path.join(cwd, ".tfai", "vector-store.json");
}

async function ensurePrivateDir(cwd: string): Promise<string> {
  assertSafeCwd(cwd);
  const dir = path.join(cwd, ".tfai");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return dir;
}

async function writeAtomic(file: string, contents: string, mode: number): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, contents, { encoding: "utf8", mode });
    await chmod(tmp, mode);
    await rename(tmp, file);
    await chmod(file, mode);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function parseAuth(raw: unknown, ctx: string): ElasticsearchAuthConfig {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    throw new UserError(`${ctx} auth is missing.`);
  }
  if (raw.type === "none") return { type: "none" };
  if (raw.type === "apiKey") {
    if (typeof raw.apiKey !== "string" || raw.apiKey.trim() === "") {
      throw new UserError(`${ctx} needs an API key.`);
    }
    return { type: "apiKey", apiKey: raw.apiKey.trim() };
  }
  if (raw.type === "basic") {
    if (typeof raw.username !== "string" || raw.username.trim() === "") {
      throw new UserError(`${ctx} needs a username.`);
    }
    if (typeof raw.password !== "string" || raw.password === "") {
      throw new UserError(`${ctx} needs a password.`);
    }
    return { type: "basic", username: raw.username.trim(), password: raw.password };
  }
  throw new UserError(`${ctx} auth type must be none, apiKey, or basic.`);
}

export function parseElasticsearchConfig(raw: unknown, ctx = "Elasticsearch"): ElasticsearchStoreConfig {
  if (!isRecord(raw)) throw new UserError(`${ctx} config is not an object.`);
  const host = typeof raw.host === "string" ? raw.host.trim() : "";
  if (!host) throw new UserError(`${ctx} needs a host.`);
  const portRaw = raw.port;
  const port =
    typeof portRaw === "number"
      ? portRaw
      : typeof portRaw === "string" && portRaw.trim() !== ""
        ? Number(portRaw)
        : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UserError(`${ctx} needs a port between 1 and 65535.`);
  }
  const index = typeof raw.index === "string" ? raw.index.trim() : typeof raw.indexName === "string" ? raw.indexName.trim() : "";
  if (!index) throw new UserError(`${ctx} needs an index name.`);

  const auth = raw.auth !== undefined ? parseAuth(raw.auth, ctx) : inferAuthFromFlatFields(raw, ctx);

  const vectorField =
    typeof raw.vectorField === "string" && raw.vectorField.trim() ? raw.vectorField.trim() : "embedding";
  const textField = typeof raw.textField === "string" && raw.textField.trim() ? raw.textField.trim() : "text";
  const sourceField =
    typeof raw.sourceField === "string" && raw.sourceField.trim() ? raw.sourceField.trim() : "source";
  const tls = raw.tls === true || raw.tls === "true";

  return {
    kind: "elasticsearch",
    host,
    port,
    index,
    auth,
    vectorField,
    textField,
    sourceField,
    tls,
  };
}

function inferAuthFromFlatFields(raw: Record<string, unknown>, ctx: string): ElasticsearchAuthConfig {
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  const username = typeof raw.username === "string" ? raw.username.trim() : "";
  const password = typeof raw.password === "string" ? raw.password : "";
  if (apiKey) return { type: "apiKey", apiKey };
  if (username || password) {
    if (!username || !password) throw new UserError(`${ctx} basic auth needs both username and password.`);
    return { type: "basic", username, password };
  }
  return { type: "none" };
}

export function parsePineconeConfig(raw: unknown, ctx = "Pinecone"): PineconeStoreConfig {
  if (!isRecord(raw)) throw new UserError(`${ctx} config is not an object.`);
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  if (!apiKey) throw new UserError(`${ctx} needs an API key.`);
  const host = typeof raw.host === "string" ? raw.host.trim() : typeof raw.endpoint === "string" ? raw.endpoint.trim() : "";
  if (!host) throw new UserError(`${ctx} needs an index host URL.`);
  const index =
    typeof raw.index === "string"
      ? raw.index.trim()
      : typeof raw.indexName === "string"
        ? raw.indexName.trim()
        : host.replace(/^https?:\/\//, "").split(".")[0] || "index";
  if (!index) throw new UserError(`${ctx} needs an index name.`);
  const namespace = typeof raw.namespace === "string" ? raw.namespace.trim() : "";
  const textField = typeof raw.textField === "string" && raw.textField.trim() ? raw.textField.trim() : "text";
  const sourceField =
    typeof raw.sourceField === "string" && raw.sourceField.trim() ? raw.sourceField.trim() : "source";
  return {
    kind: "pinecone",
    apiKey,
    host,
    index,
    namespace: namespace || undefined,
    textField,
    sourceField,
  };
}

export function parseWeaviateConfig(raw: unknown, ctx = "Weaviate"): WeaviateStoreConfig {
  if (!isRecord(raw)) throw new UserError(`${ctx} config is not an object.`);
  const url =
    typeof raw.url === "string"
      ? raw.url.trim()
      : typeof raw.host === "string"
        ? raw.host.trim()
        : typeof raw.endpoint === "string"
          ? raw.endpoint.trim()
          : "";
  if (!url) throw new UserError(`${ctx} needs a REST URL.`);
  const collection =
    typeof raw.collection === "string"
      ? raw.collection.trim()
      : typeof raw.className === "string"
        ? raw.className.trim()
        : typeof raw.index === "string"
          ? raw.index.trim()
          : typeof raw.indexName === "string"
            ? raw.indexName.trim()
            : "";
  if (!collection) throw new UserError(`${ctx} needs a collection / class name.`);
  const apiKey = typeof raw.apiKey === "string" && raw.apiKey.trim() ? raw.apiKey.trim() : undefined;
  const textField = typeof raw.textField === "string" && raw.textField.trim() ? raw.textField.trim() : "text";
  const sourceField =
    typeof raw.sourceField === "string" && raw.sourceField.trim() ? raw.sourceField.trim() : "source";
  return {
    kind: "weaviate",
    url,
    apiKey,
    collection,
    textField,
    sourceField,
  };
}

function parseFile(raw: unknown): VectorStoreFile {
  if (!isRecord(raw)) throw new UserError("Vector store config is not a JSON object.");
  if (raw.version !== 1) throw new UserError("Vector store config was written by a different tfai version.");
  const active =
    raw.active === null || raw.active === undefined || raw.active === "local"
      ? null
      : typeof raw.active === "string"
        ? raw.active
        : null;
  if (active !== null && active !== "elasticsearch" && active !== "pinecone" && active !== "weaviate") {
    throw new UserError(`Unknown active vector store "${String(raw.active)}".`);
  }

  const storesRaw = isRecord(raw.stores) ? raw.stores : {};
  const stores: VectorStoreFile["stores"] = {};
  if (storesRaw.elasticsearch !== undefined) {
    stores.elasticsearch = parseElasticsearchConfig(storesRaw.elasticsearch);
  }
  if (storesRaw.pinecone !== undefined) {
    stores.pinecone = parsePineconeConfig(storesRaw.pinecone);
  }
  if (storesRaw.weaviate !== undefined) {
    stores.weaviate = parseWeaviateConfig(storesRaw.weaviate);
  }

  if (active === "elasticsearch" && !stores.elasticsearch) {
    throw new UserError("Active store is elasticsearch but no Elasticsearch settings are on file.");
  }
  if (active === "pinecone" && !stores.pinecone) {
    throw new UserError("Active store is pinecone but no Pinecone settings are on file.");
  }
  if (active === "weaviate" && !stores.weaviate) {
    throw new UserError("Active store is weaviate but no Weaviate settings are on file.");
  }

  return {
    version: 1,
    active: active as VectorStoreFile["active"],
    stores,
  };
}

/** Env overrides win for secrets so keys need not sit in the JSON file. */
export function elasticsearchConfigFromEnv(
  base?: ElasticsearchStoreConfig | null,
): ElasticsearchStoreConfig | null {
  const kind = process.env.TFAI_VECTOR_STORE_KIND?.trim().toLowerCase();
  const host = process.env.TFAI_ES_HOST?.trim() || base?.host || "";
  const portEnv = process.env.TFAI_ES_PORT?.trim();
  const port = portEnv ? Number(portEnv) : base?.port;
  const index = process.env.TFAI_ES_INDEX?.trim() || base?.index || "";
  const apiKey = process.env.TFAI_ES_API_KEY?.trim();
  const username = process.env.TFAI_ES_USERNAME?.trim();
  const password = process.env.TFAI_ES_PASSWORD;
  const tlsEnv = process.env.TFAI_ES_TLS?.trim().toLowerCase();

  const wantsEs = kind === "elasticsearch" || Boolean(process.env.TFAI_ES_HOST?.trim()) || Boolean(base);
  if (!wantsEs) return null;
  if (!host || !port || !index) {
    if (kind === "elasticsearch") {
      throw new UserError("Elasticsearch env config needs TFAI_ES_HOST, TFAI_ES_PORT, and TFAI_ES_INDEX.");
    }
    return base ?? null;
  }

  let auth: ElasticsearchAuthConfig = base?.auth ?? { type: "none" };
  if (apiKey) auth = { type: "apiKey", apiKey };
  else if (username || password !== undefined) {
    if (!username || password === undefined || password === "") {
      throw new UserError("TFAI_ES_USERNAME and TFAI_ES_PASSWORD must both be set for basic auth.");
    }
    auth = { type: "basic", username, password };
  }

  return parseElasticsearchConfig({
    host,
    port,
    index,
    auth,
    vectorField: process.env.TFAI_ES_VECTOR_FIELD?.trim() || base?.vectorField,
    textField: process.env.TFAI_ES_TEXT_FIELD?.trim() || base?.textField,
    sourceField: process.env.TFAI_ES_SOURCE_FIELD?.trim() || base?.sourceField,
    tls: tlsEnv === "1" || tlsEnv === "true" ? true : tlsEnv === "0" || tlsEnv === "false" ? false : base?.tls,
  });
}

export function pineconeConfigFromEnv(base?: PineconeStoreConfig | null): PineconeStoreConfig | null {
  const kind = process.env.TFAI_VECTOR_STORE_KIND?.trim().toLowerCase();
  const apiKey = process.env.TFAI_PINECONE_API_KEY?.trim() || base?.apiKey || "";
  const host = process.env.TFAI_PINECONE_HOST?.trim() || base?.host || "";
  const index = process.env.TFAI_PINECONE_INDEX?.trim() || base?.index || "";
  const wants =
    kind === "pinecone" || Boolean(process.env.TFAI_PINECONE_API_KEY?.trim()) || Boolean(process.env.TFAI_PINECONE_HOST?.trim()) || Boolean(base);
  if (!wants) return null;
  if (!apiKey || !host) {
    if (kind === "pinecone") {
      throw new UserError("Pinecone env config needs TFAI_PINECONE_API_KEY and TFAI_PINECONE_HOST.");
    }
    return base ?? null;
  }
  return parsePineconeConfig({
    apiKey,
    host,
    index: index || host.replace(/^https?:\/\//, "").split(".")[0] || "index",
    namespace: process.env.TFAI_PINECONE_NAMESPACE?.trim() || base?.namespace,
    textField: process.env.TFAI_PINECONE_TEXT_FIELD?.trim() || base?.textField,
    sourceField: process.env.TFAI_PINECONE_SOURCE_FIELD?.trim() || base?.sourceField,
  });
}

export function weaviateConfigFromEnv(base?: WeaviateStoreConfig | null): WeaviateStoreConfig | null {
  const kind = process.env.TFAI_VECTOR_STORE_KIND?.trim().toLowerCase();
  const url = process.env.TFAI_WEAVIATE_URL?.trim() || base?.url || "";
  const apiKey = process.env.TFAI_WEAVIATE_API_KEY?.trim() || base?.apiKey;
  const collection =
    process.env.TFAI_WEAVIATE_COLLECTION?.trim() ||
    process.env.TFAI_WEAVIATE_CLASS?.trim() ||
    base?.collection ||
    "";
  const wants =
    kind === "weaviate" || Boolean(process.env.TFAI_WEAVIATE_URL?.trim()) || Boolean(base);
  if (!wants) return null;
  if (!url || !collection) {
    if (kind === "weaviate") {
      throw new UserError("Weaviate env config needs TFAI_WEAVIATE_URL and TFAI_WEAVIATE_COLLECTION.");
    }
    return base ?? null;
  }
  return parseWeaviateConfig({
    url,
    apiKey,
    collection,
    textField: process.env.TFAI_WEAVIATE_TEXT_FIELD?.trim() || base?.textField,
    sourceField: process.env.TFAI_WEAVIATE_SOURCE_FIELD?.trim() || base?.sourceField,
  });
}

export async function loadVectorStoreFile(cwd: string): Promise<VectorStoreFile | null> {
  try {
    const body = await readFile(vectorStoreConfigPath(cwd), "utf8");
    return parseFile(JSON.parse(body) as unknown);
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") {
      return null;
    }
    if (err instanceof UserError) throw err;
    throw new UserError(
      "Could not read .tfai/vector-store.json. Fix or remove that file, then connect again from the dashboard.",
    );
  }
}

export async function saveVectorStoreFile(cwd: string, file: VectorStoreFile): Promise<string> {
  await ensurePrivateDir(cwd);
  const target = vectorStoreConfigPath(cwd);
  await writeAtomic(target, `${JSON.stringify(file, null, 2)}\n`, 0o600);
  return target;
}

async function mergeAndSave(
  cwd: string,
  active: Exclude<VectorStoreKind, "local">,
  patch: VectorStoreFile["stores"],
): Promise<VectorStoreFile> {
  const existing = await loadVectorStoreFile(cwd);
  const next: VectorStoreFile = {
    version: 1,
    active,
    stores: { ...(existing?.stores ?? {}), ...patch },
  };
  await saveVectorStoreFile(cwd, next);
  return next;
}

export async function saveElasticsearchConnection(
  cwd: string,
  config: ElasticsearchStoreConfig,
): Promise<VectorStorePublicInfo> {
  const parsed = parseElasticsearchConfig(config);
  await mergeAndSave(cwd, "elasticsearch", { elasticsearch: parsed });
  return publicInfoForElasticsearch(parsed, true);
}

export async function savePineconeConnection(
  cwd: string,
  config: PineconeStoreConfig,
): Promise<VectorStorePublicInfo> {
  const parsed = parsePineconeConfig(config);
  await mergeAndSave(cwd, "pinecone", { pinecone: parsed });
  return publicInfoForPinecone(parsed, true);
}

export async function saveWeaviateConnection(
  cwd: string,
  config: WeaviateStoreConfig,
): Promise<VectorStorePublicInfo> {
  const parsed = parseWeaviateConfig(config);
  await mergeAndSave(cwd, "weaviate", { weaviate: parsed });
  return publicInfoForWeaviate(parsed, true);
}

export async function clearRemoteVectorStore(cwd: string): Promise<VectorStorePublicInfo> {
  const existing = await loadVectorStoreFile(cwd);
  if (!existing) return localVectorStoreInfo(true);
  const next: VectorStoreFile = {
    version: 1,
    active: null,
    stores: existing.stores,
  };
  await saveVectorStoreFile(cwd, next);
  return localVectorStoreInfo(true);
}

export type ResolvedVectorStoreSelection =
  | { kind: "local"; info: VectorStorePublicInfo }
  | { kind: "elasticsearch"; config: ElasticsearchStoreConfig; info: VectorStorePublicInfo }
  | { kind: "pinecone"; config: PineconeStoreConfig; info: VectorStorePublicInfo }
  | { kind: "weaviate"; config: WeaviateStoreConfig; info: VectorStorePublicInfo };

/**
 * Resolve which store RAG should use. Env kind wins; otherwise file active;
 * env host/key hints can activate a remote without a config file.
 */
export async function resolveVectorStoreSelection(cwd: string): Promise<ResolvedVectorStoreSelection> {
  const file = await loadVectorStoreFile(cwd);
  const envKind = process.env.TFAI_VECTOR_STORE_KIND?.trim().toLowerCase() as VectorStoreKind | "";

  const fileEs = file?.stores.elasticsearch ?? null;
  const filePine = file?.stores.pinecone ?? null;
  const fileWeav = file?.stores.weaviate ?? null;
  const es = elasticsearchConfigFromEnv(fileEs);
  const pine = pineconeConfigFromEnv(filePine);
  const weav = weaviateConfigFromEnv(fileWeav);

  let chosen: Exclude<VectorStoreKind, "local"> | "local" | null = null;
  if (envKind === "local") chosen = "local";
  else if (envKind === "elasticsearch" || envKind === "pinecone" || envKind === "weaviate") chosen = envKind;
  else if (file?.active === "elasticsearch" || file?.active === "pinecone" || file?.active === "weaviate") {
    chosen = file.active;
  } else if (process.env.TFAI_ES_HOST?.trim()) chosen = "elasticsearch";
  else if (process.env.TFAI_PINECONE_API_KEY?.trim() || process.env.TFAI_PINECONE_HOST?.trim()) chosen = "pinecone";
  else if (process.env.TFAI_WEAVIATE_URL?.trim()) chosen = "weaviate";

  if (chosen === "elasticsearch" && es) {
    return { kind: "elasticsearch", config: es, info: publicInfoForElasticsearch(es, true) };
  }
  if (chosen === "pinecone" && pine) {
    return { kind: "pinecone", config: pine, info: publicInfoForPinecone(pine, true) };
  }
  if (chosen === "weaviate" && weav) {
    return { kind: "weaviate", config: weav, info: publicInfoForWeaviate(weav, true) };
  }
  return { kind: "local", info: localVectorStoreInfo(true) };
}

export async function getActiveVectorStorePublicInfo(cwd: string): Promise<VectorStorePublicInfo> {
  const selection = await resolveVectorStoreSelection(cwd);
  return selection.info;
}

/**
 * Stores available for the query-workspace selector: local always, plus each
 * remote store that has settings on file (or env overlays).
 */
export async function listRegisteredVectorStores(cwd: string): Promise<VectorStorePublicInfo[]> {
  const file = await loadVectorStoreFile(cwd);
  const active = await resolveVectorStoreSelection(cwd);
  const out: VectorStorePublicInfo[] = [localVectorStoreInfo(active.kind === "local")];

  const es = elasticsearchConfigFromEnv(file?.stores.elasticsearch ?? null);
  if (es) out.push(publicInfoForElasticsearch(es, active.kind === "elasticsearch"));

  const pine = pineconeConfigFromEnv(file?.stores.pinecone ?? null);
  if (pine) out.push(publicInfoForPinecone(pine, active.kind === "pinecone"));

  const weav = weaviateConfigFromEnv(file?.stores.weaviate ?? null);
  if (weav) out.push(publicInfoForWeaviate(weav, active.kind === "weaviate"));

  return out;
}

/** Resolve a specific registered store for a one-off RAG ask without changing file active. */
export async function resolveVectorStoreSelectionForKind(
  cwd: string,
  kind: VectorStoreKind | string,
): Promise<ResolvedVectorStoreSelection> {
  const normalized = kind.trim().toLowerCase();
  if (!normalized || normalized === "local") {
    return { kind: "local", info: localVectorStoreInfo(true) };
  }

  const file = await loadVectorStoreFile(cwd);
  if (normalized === "elasticsearch") {
    const es = elasticsearchConfigFromEnv(file?.stores.elasticsearch ?? null);
    if (!es) {
      throw new UserError(
        "Elasticsearch is not registered yet. Connect it in the ETL loading workspace first.",
      );
    }
    return { kind: "elasticsearch", config: es, info: publicInfoForElasticsearch(es, true) };
  }
  if (normalized === "pinecone") {
    const pine = pineconeConfigFromEnv(file?.stores.pinecone ?? null);
    if (!pine) {
      throw new UserError("Pinecone is not registered yet. Connect it in the ETL loading workspace first.");
    }
    return { kind: "pinecone", config: pine, info: publicInfoForPinecone(pine, true) };
  }
  if (normalized === "weaviate") {
    const weav = weaviateConfigFromEnv(file?.stores.weaviate ?? null);
    if (!weav) {
      throw new UserError("Weaviate is not registered yet. Connect it in the ETL loading workspace first.");
    }
    return { kind: "weaviate", config: weav, info: publicInfoForWeaviate(weav, true) };
  }
  throw new UserError(`Unknown vector store kind "${kind}".`);
}

/** Strip secrets from a dropped JSON connect payload before echoing to the UI. */
export function redactConnectPayload(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = { ...raw };
  if (typeof out.apiKey === "string" && out.apiKey) out.apiKey = "••••••••";
  if (typeof out.password === "string" && out.password) out.password = "••••••••";
  if (isRecord(out.auth)) {
    const auth = { ...out.auth };
    if (typeof auth.apiKey === "string" && auth.apiKey) auth.apiKey = "••••••••";
    if (typeof auth.password === "string" && auth.password) auth.password = "••••••••";
    out.auth = auth;
  }
  return out;
}
