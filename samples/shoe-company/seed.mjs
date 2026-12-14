/**
 * Seed a sample shoe-store SQLite database for demos and AI experiments.
 * Regenerates samples/shoe-company/shoe-company.db every run (fixed RNG seed).
 *
 * Usage: node samples/shoe-company/seed.mjs
 *    or: npm run seed:shoes
 */

import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unlinkSync, existsSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, "shoe-company.db");

/** Mulberry32 — small deterministic PRNG so re-seeding yields the same data. */
function mulberry32(seed) {
  let t = seed >>> 0;
  return function next() {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20241212);

function pick(arr) {
  return arr[Math.floor(rand() * arr.length)];
}

function randInt(min, max) {
  return min + Math.floor(rand() * (max - min + 1));
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** Inclusive date range as YYYY-MM-DD strings. */
function randomDate(start, end) {
  const a = Date.parse(start);
  const b = Date.parse(end);
  const t = a + Math.floor(rand() * (b - a + 1));
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function money(n) {
  return Math.round(n * 100) / 100;
}

const FIRST_NAMES = [
  "Ava", "Mia", "Noah", "Liam", "Emma", "Olivia", "Sophia", "Jackson",
  "Amelia", "Lucas", "Harper", "Ethan", "Isabella", "Mason", "Charlotte",
  "Logan", "Evelyn", "James", "Abigail", "Benjamin", "Ella", "Henry",
  "Scarlett", "Alexander", "Grace", "Michael", "Chloe", "Daniel", "Zoe",
  "Matthew", "Lily", "Samuel", "Hannah", "David", "Layla", "Joseph",
  "Riley", "Carter", "Nora", "Owen", "Camila", "Wyatt", "Aria", "John",
  "Penelope", "Jack", "Lillian", "Luke", "Addison", "Julian", "Aubrey",
  "Levi", "Ellie", "Isaac", "Stella", "Gabriel", "Natalie", "Julian",
  "Zoe", "Anthony", "Leah", "Dylan", "Hazel", "Caleb", "Violet",
];

const LAST_NAMES = [
  "Nguyen", "Patel", "Garcia", "Kim", "Smith", "Johnson", "Williams",
  "Brown", "Jones", "Miller", "Davis", "Rodriguez", "Martinez", "Hernandez",
  "Lopez", "Gonzalez", "Wilson", "Anderson", "Thomas", "Taylor", "Moore",
  "Jackson", "Martin", "Lee", "Perez", "Thompson", "White", "Harris",
  "Sanchez", "Clark", "Ramirez", "Lewis", "Robinson", "Walker", "Young",
  "Allen", "King", "Wright", "Scott", "Torres", "Nguyen", "Hill", "Flores",
  "Green", "Adams", "Nelson", "Baker", "Hall", "Rivera", "Campbell",
];

const CITIES = [
  "Austin, TX", "Denver, CO", "Portland, OR", "Seattle, WA", "Chicago, IL",
  "Boston, MA", "Atlanta, GA", "Nashville, TN", "Phoenix, AZ", "San Diego, CA",
  "Minneapolis, MN", "Charlotte, NC", "Columbus, OH", "Detroit, MI",
  "Philadelphia, PA", "Miami, FL", "Dallas, TX", "Salt Lake City, UT",
];

const LOYALTY = ["bronze", "silver", "gold", "platinum"];

const BRANDS = [
  "StrideCo", "PeakForm", "UrbanSole", "TrailCraft", "HarborWalk",
  "NovaStep", "RidgeLine", "CloudPace",
];

const SNEAKER_NAMES = [
  "Daily Runner", "City Sprint", "Court Flex", "Metro Jog", "Pulse Lite",
  "Velocity X", "SoftPath", "Horizon Knit",
];
const BOOT_NAMES = [
  "Work Boot", "Winter Hiker", "Chelsea Classic", "Trail Ankle",
  "Storm Shield", "Ranch Boot", "Summit Lace",
];
const SANDAL_NAMES = [
  "Beach Slide", "River Thong", "Garden Clog", "Boardwalk Sandal",
  "Sun Strap", "Dock Flip",
];

const COLORS = [
  "black", "white", "navy", "gray", "brown", "olive", "red", "beige", "blue",
];
const SIZES = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 13];

const STORES = [
  { name: "Downtown Flagship", city: "Austin, TX", channel: "retail" },
  { name: "Riverwalk Shop", city: "San Antonio, TX", channel: "retail" },
  { name: "Pearl District", city: "Portland, OR", channel: "retail" },
  { name: "Capitol Hill", city: "Seattle, WA", channel: "retail" },
  { name: "Wicker Park", city: "Chicago, IL", channel: "retail" },
  { name: "Back Bay", city: "Boston, MA", channel: "retail" },
  { name: "Online Store", city: "Nationwide", channel: "online" },
  { name: "Mobile Pop-up", city: "Various", channel: "popup" },
];

function buildProducts() {
  const products = [];
  let id = 1;
  for (const brand of BRANDS) {
    for (const name of SNEAKER_NAMES) {
      products.push({
        id: id++,
        name: `${brand} ${name}`,
        brand,
        category: "sneakers",
        size: pick(SIZES),
        color: pick(COLORS),
        price: money(randInt(59, 189) + (rand() > 0.5 ? 0.99 : 0)),
      });
    }
    for (const name of BOOT_NAMES) {
      products.push({
        id: id++,
        name: `${brand} ${name}`,
        brand,
        category: "boots",
        size: pick(SIZES),
        color: pick(COLORS),
        price: money(randInt(89, 249) + (rand() > 0.5 ? 0.99 : 0)),
      });
    }
    for (const name of SANDAL_NAMES) {
      products.push({
        id: id++,
        name: `${brand} ${name}`,
        brand,
        category: "sandals",
        size: pick(SIZES),
        color: pick(COLORS),
        price: money(randInt(24, 79) + (rand() > 0.5 ? 0.99 : 0)),
      });
    }
  }
  return products;
}

function buildCustomers(count) {
  const customers = [];
  const usedEmails = new Set();
  for (let i = 1; i <= count; i++) {
    const first = pick(FIRST_NAMES);
    const last = pick(LAST_NAMES);
    let email = `${first.toLowerCase()}.${last.toLowerCase()}${i}@example.com`;
    while (usedEmails.has(email)) {
      email = `${first.toLowerCase()}.${last.toLowerCase()}${i}${randInt(1, 99)}@example.com`;
    }
    usedEmails.add(email);
    customers.push({
      id: i,
      name: `${first} ${last}`,
      email,
      signup_date: randomDate("2023-01-01", "2025-06-01"),
      location: pick(CITIES),
      loyalty_tier: pick(LOYALTY),
    });
  }
  return customers;
}

function buildOrders(customers, products, stores, count) {
  const orders = [];
  // Bias so some customers buy more than once (for "repeat customers" demos).
  const heavyBuyers = customers
    .slice()
    .sort(() => rand() - 0.5)
    .slice(0, Math.floor(customers.length * 0.35))
    .map((c) => c.id);

  for (let i = 1; i <= count; i++) {
    const useHeavy = rand() < 0.55;
    const customerId = useHeavy
      ? pick(heavyBuyers)
      : customers[randInt(0, customers.length - 1)].id;
    const product = products[randInt(0, products.length - 1)];
    const store = stores[randInt(0, stores.length - 1)];
    const quantity = rand() < 0.85 ? 1 : randInt(2, 3);
    const discount =
      rand() < 0.7 ? 0 : money(product.price * quantity * (randInt(5, 20) / 100));
    orders.push({
      id: i,
      customer_id: customerId,
      product_id: product.id,
      quantity,
      unit_price: product.price,
      discount,
      order_date: randomDate("2024-01-01", "2025-12-01"),
      store_id: store.id,
    });
  }
  return orders;
}

function main() {
  if (existsSync(DB_PATH)) {
    unlinkSync(DB_PATH);
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE stores (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('retail', 'online', 'popup'))
    );

    CREATE TABLE customers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      signup_date TEXT NOT NULL,
      location TEXT NOT NULL,
      loyalty_tier TEXT NOT NULL CHECK (loyalty_tier IN ('bronze', 'silver', 'gold', 'platinum'))
    );

    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      brand TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('sneakers', 'boots', 'sandals')),
      size REAL NOT NULL,
      color TEXT NOT NULL,
      price REAL NOT NULL
    );

    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      discount REAL NOT NULL DEFAULT 0,
      order_date TEXT NOT NULL,
      store_id INTEGER NOT NULL REFERENCES stores(id)
    );
  `);

  const products = buildProducts();
  const customers = buildCustomers(220);
  const stores = STORES.map((s, i) => ({ id: i + 1, ...s }));
  const orders = buildOrders(customers, products, stores, 650);

  const insertStore = db.prepare(
    "INSERT INTO stores (id, name, city, channel) VALUES (?, ?, ?, ?)",
  );
  for (const s of stores) {
    insertStore.run(s.id, s.name, s.city, s.channel);
  }

  const insertCustomer = db.prepare(
    "INSERT INTO customers (id, name, email, signup_date, location, loyalty_tier) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const c of customers) {
    insertCustomer.run(c.id, c.name, c.email, c.signup_date, c.location, c.loyalty_tier);
  }

  const insertProduct = db.prepare(
    "INSERT INTO products (id, name, brand, category, size, color, price) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const p of products) {
    insertProduct.run(p.id, p.name, p.brand, p.category, p.size, p.color, p.price);
  }

  const insertOrder = db.prepare(
    "INSERT INTO orders (id, customer_id, product_id, quantity, unit_price, discount, order_date, store_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const o of orders) {
    insertOrder.run(
      o.id,
      o.customer_id,
      o.product_id,
      o.quantity,
      o.unit_price,
      o.discount,
      o.order_date,
      o.store_id,
    );
  }

  const counts = {
    stores: db.prepare("SELECT COUNT(*) AS n FROM stores").get().n,
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    products: db.prepare("SELECT COUNT(*) AS n FROM products").get().n,
    orders: db.prepare("SELECT COUNT(*) AS n FROM orders").get().n,
  };

  db.close();

  console.log(`Wrote ${DB_PATH}`);
  console.log(
    `Row counts — stores: ${counts.stores}, customers: ${counts.customers}, products: ${counts.products}, orders: ${counts.orders}`,
  );
}

main();
