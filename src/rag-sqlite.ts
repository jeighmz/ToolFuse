import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { UserError } from "./errors.js";

export const DEFAULT_SHOE_DB = "samples/shoe-company/shoe-company.db";

export type SqliteDoc = {
  /** Stable id used as the chunk source label. */
  source: string;
  text: string;
};

type StoreRow = { id: number; name: string; city: string; channel: string };
type CustomerRow = {
  id: number;
  name: string;
  email: string;
  signup_date: string;
  location: string;
  loyalty_tier: string;
};
type ProductRow = {
  id: number;
  name: string;
  brand: string;
  category: string;
  size: number | string;
  color: string;
  price: number;
};
type OrderRow = {
  id: number;
  quantity: number;
  unit_price: number;
  discount: number;
  order_date: string;
  customer_name: string;
  product_name: string;
  brand: string;
  store_name: string;
};

/**
 * Turn shoe-company (or compatible) SQLite rows into plain-language passages
 * for local RAG. Demo-oriented: readable text, not a full warehouse export.
 */
export function loadSqliteDocuments(dbPath: string): SqliteDoc[] {
  const resolved = path.resolve(dbPath);
  if (!existsSync(resolved)) {
    throw new UserError(
      `Could not find that database at ${dbPath}. Run npm run seed:shoes first, or pass a different path.`,
    );
  }

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(resolved, { readOnly: true });
  } catch {
    throw new UserError(`Could not open ${dbPath}. Is it a valid SQLite file?`);
  }

  try {
    const docs: SqliteDoc[] = [];

    const stores = db.prepare("SELECT id, name, city, channel FROM stores ORDER BY id").all() as StoreRow[];
    for (const row of stores) {
      docs.push({
        source: `sqlite:stores/${row.id}`,
        text: [
          `Store record #${row.id}.`,
          `Name: ${row.name}.`,
          `City: ${row.city}.`,
          `Channel: ${row.channel}.`,
          `This is one of the places where shoe sales are recorded.`,
        ].join(" "),
      });
    }

    const products = db
      .prepare("SELECT id, name, brand, category, size, color, price FROM products ORDER BY id")
      .all() as ProductRow[];
    for (const row of products) {
      docs.push({
        source: `sqlite:products/${row.id}`,
        text: [
          `Product record #${row.id}.`,
          `Name: ${row.name}.`,
          `Brand: ${row.brand}.`,
          `Category: ${row.category}.`,
          `Size: ${row.size}.`,
          `Color: ${row.color}.`,
          `List price: $${Number(row.price).toFixed(2)}.`,
        ].join(" "),
      });
    }

    const customers = db
      .prepare(
        "SELECT id, name, email, signup_date, location, loyalty_tier FROM customers ORDER BY id",
      )
      .all() as CustomerRow[];
    for (const row of customers) {
      docs.push({
        source: `sqlite:customers/${row.id}`,
        text: [
          `Customer record #${row.id}.`,
          `Name: ${row.name}.`,
          `Email: ${row.email}.`,
          `Signed up: ${row.signup_date}.`,
          `Location: ${row.location}.`,
          `Loyalty tier: ${row.loyalty_tier}.`,
        ].join(" "),
      });
    }

    // Cap orders for a snappy demo ingest while keeping recent sales.
    const orders = db
      .prepare(
        `SELECT o.id, o.quantity, o.unit_price, o.discount, o.order_date,
                c.name AS customer_name, p.name AS product_name, p.brand AS brand,
                s.name AS store_name
         FROM orders o
         JOIN customers c ON c.id = o.customer_id
         JOIN products p ON p.id = o.product_id
         JOIN stores s ON s.id = o.store_id
         ORDER BY o.order_date DESC, o.id DESC
         LIMIT 200`,
      )
      .all() as OrderRow[];
    for (const row of orders) {
      const gross = Number(row.quantity) * Number(row.unit_price);
      const net = gross - Number(row.discount);
      docs.push({
        source: `sqlite:orders/${row.id}`,
        text: [
          `Order line #${row.id} on ${row.order_date}.`,
          `Customer: ${row.customer_name}.`,
          `Product: ${row.product_name} (${row.brand}).`,
          `Quantity: ${row.quantity}.`,
          `Unit price: $${Number(row.unit_price).toFixed(2)}.`,
          `Discount: $${Number(row.discount).toFixed(2)}.`,
          `Line total after discount: $${net.toFixed(2)}.`,
          `Sold at: ${row.store_name}.`,
        ].join(" "),
      });
    }

    if (docs.length === 0) {
      throw new UserError("That database has no rows to index yet.");
    }
    return docs;
  } finally {
    db.close();
  }
}
