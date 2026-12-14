# Sample shoe company database

A small, made-up shoe store’s sales records in one SQLite file. Use it to practice asking questions of business data (with SQL or with an AI tool) without touching a real company database.

## What’s in the file

The database file is `shoe-company.db`. It has four tables:

| Table | What it holds |
| --- | --- |
| **customers** | People who shop with the store — name, email, when they signed up, city, and loyalty tier (bronze / silver / gold / platinum). |
| **products** | Shoes for sale — name, brand, category (sneakers, boots, or sandals), size, color, and list price. |
| **stores** | Places sales happen — downtown shops, the online store, and a pop-up truck (name, city, channel). |
| **orders** | Each sale line — which customer bought which product, how many pairs, price, any discount, date, and which store. |

Fake data covers roughly **January 2024 through November 2025** (about 23 months), with a few hundred customers, products, and orders.

## Recreate the sample (optional)

ToolFuse includes `shoe-company.db` so you can start querying it right away. To rebuild it, run the following from the **ToolFuse** project folder with Node.js 24:

```bash
npm run seed:shoes
```

Or:

```bash
node samples/shoe-company/seed.mjs
```

That recreates `shoe-company.db` next to this README. The numbers are **stable** — running seed again produces the same fake shop every time — so the example answers below should match what you see.

Open the file with any SQLite browser (for example [DB Browser for SQLite](https://sqlitebrowser.org/)), or run queries from the terminal:

```bash
sqlite3 samples/shoe-company/shoe-company.db
```

(If `sqlite3` isn’t installed, the seed script alone is enough; many AI tools can read the `.db` file directly.)

## Example questions (copy-paste queries)

### 1. Top-selling products

Which shoes sold the most pairs?

```sql
SELECT p.name, p.brand, p.category,
       SUM(o.quantity) AS pairs_sold,
       ROUND(SUM(o.quantity * o.unit_price - o.discount), 2) AS revenue
FROM orders o
JOIN products p ON p.id = o.product_id
GROUP BY p.id
ORDER BY pairs_sold DESC
LIMIT 5;
```

**What you should see:** Five rows. Columns are product name, brand, category, how many pairs sold, and revenue after discounts. The top row is *TrailCraft City Sprint* (13 pairs).

### 2. Revenue by month

How did sales change over time?

```sql
SELECT substr(order_date, 1, 7) AS month,
       COUNT(*) AS orders,
       ROUND(SUM(quantity * unit_price - discount), 2) AS revenue
FROM orders
GROUP BY month
ORDER BY month;
```

**What you should see:** One row per month (2024-01 through 2025-11). Columns are month, number of order lines, and revenue. Early 2024 starts around $3k–$5k per month.

### 3. Repeat customers

Who came back more than once?

```sql
SELECT c.name, c.email, c.loyalty_tier,
       COUNT(o.id) AS order_count,
       ROUND(SUM(o.quantity * o.unit_price - o.discount), 2) AS total_spent
FROM customers c
JOIN orders o ON o.customer_id = c.id
GROUP BY c.id
HAVING order_count >= 2
ORDER BY order_count DESC, total_spent DESC
LIMIT 10;
```

**What you should see:** Customers with at least two purchases, sorted by how often they buy. The busiest shopper is *Scarlett Rivera* (12 orders).

### 4. Revenue by channel (optional)

Do retail stores, online, or pop-ups bring in more money?

```sql
SELECT s.channel,
       COUNT(o.id) AS orders,
       ROUND(SUM(o.quantity * o.unit_price - o.discount), 2) AS revenue
FROM orders o
JOIN stores s ON s.id = o.store_id
GROUP BY s.channel
ORDER BY revenue DESC;
```

**What you should see:** Three rows — `retail`, `popup`, and `online` — with order counts and revenue. Retail is the largest channel in this sample.

## Row counts (after seed)

| Table | Rows |
| --- | ---: |
| stores | 8 |
| customers | 220 |
| products | 168 |
| orders | 650 |

## Notes for consultants

- All names and emails are fake (`@example.com`).
- This is demo data only — safe to share in workshops and AI trials.
- Prefer asking questions against this file before connecting anything to a live business database.
