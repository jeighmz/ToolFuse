import { UserError } from "./errors.js";
import { publicDatabaseTarget, type DbCollection, type StructuredDbConnector } from "./db-connector.js";

export type MongoDeps = {
  ping?: () => Promise<void>;
  listCollectionNames?: () => Promise<readonly string[]>;
  sampleFields?: (collection: string) => Promise<readonly string[]>;
};

export function createMongodbConnector(
  config: { connectionString: string },
  deps: MongoDeps = {},
): StructuredDbConnector {
  return {
    kind: "mongodb",
    label: "MongoDB",
    describe() {
      return {
        kind: "mongodb",
        label: "MongoDB",
        target: publicDatabaseTarget(config.connectionString),
        authMode: "connectionString",
      };
    },
    async ping() {
      if (deps.ping) {
        await deps.ping();
        return;
      }
      await withMongo(config.connectionString, async (db) => {
        await db.command({ ping: 1 });
      });
    },
    async listCollections() {
      if (deps.listCollectionNames) {
        const names = await deps.listCollectionNames();
        const collections: DbCollection[] = [];
        for (const name of names) {
          const fields = deps.sampleFields ? await deps.sampleFields(name) : [];
          collections.push({
            name,
            columns: fields.map((field) => ({ name: field, type: "document" })),
          });
        }
        return collections;
      }
      return withMongo(config.connectionString, async (db) => {
        const listed = await db.listCollections({}, { nameOnly: true }).toArray();
        const collections: DbCollection[] = [];
        for (const entry of listed) {
          const name = typeof entry.name === "string" ? entry.name : "";
          if (!name || name.startsWith("system.")) continue;
          const sample = await db.collection(name).findOne({});
          const fields = sample ? Object.keys(sample) : [];
          collections.push({
            name,
            columns: fields.map((field) => ({ name: field, type: "document" })),
          });
        }
        return collections;
      });
    },
  };
}

async function withMongo<T>(
  connectionString: string,
  fn: (db: import("mongodb").Db) => Promise<T>,
): Promise<T> {
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(connectionString, { serverSelectionTimeoutMS: 8_000 });
  try {
    await client.connect();
    return await fn(client.db());
  } catch {
    throw new UserError("MongoDB refused the connection. Check the URL and network access.");
  } finally {
    await client.close().catch(() => undefined);
  }
}
