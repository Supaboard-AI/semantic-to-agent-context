/**
 * The benchmark database (docs/plans/benchmark.md §1): an in-memory DuckDB with synthetic data in
 * the Metabase Sample Database's schema. Generated from a fixed seed and fixed dates, so every run
 * and every machine sees the same rows. Names match the fixture's bindings ("PUBLIC"."ORDERS"),
 * so Metabase's compiled SQL runs unchanged.
 */
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";

export type Value = string | number | boolean | null;
export interface Result {
  columns: string[];
  rows: Value[][];
}

export interface Db {
  query(sql: string): Promise<Result>;
  /** Tables and columns, as the agent sees them in every condition. */
  schema(): Promise<string>;
  close(): void;
}

export async function createSampleDb(): Promise<Db> {
  const instance = await DuckDBInstance.create(":memory:");
  const conn = await instance.connect();
  await load(conn);
  return {
    async query(sql) {
      const reader = await conn.runAndReadAll(sql);
      return { columns: reader.columnNames(), rows: reader.getRowsJS().map((r) => r.map(plain)) };
    },
    async schema() {
      const reader = await conn.runAndReadAll(
        `SELECT table_schema, table_name, column_name, data_type
         FROM information_schema.columns ORDER BY table_name, ordinal_position`,
      );
      const tables = new Map<string, string[]>();
      for (const [schema, table, column, type] of reader.getRowsJS() as string[][]) {
        const key = `"${schema}"."${table}"`;
        tables.set(key, [...(tables.get(key) ?? []), `"${column}" ${type}`]);
      }
      return [...tables].map(([t, cols]) => `${t} (${cols.join(", ")})`).join("\n");
    },
    close: () => conn.closeSync(),
  };
}

/** DuckDB values → JSON-friendly ones: bigints become numbers, timestamps ISO strings. */
function plain(v: unknown): Value {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) return v.toISOString().replace(".000Z", "").replace("T00:00:00", "");
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean")
    return v;
  return String(v);
}

// ── Synthetic data ──────────────────────────────────────────────────────────────────────────

/** mulberry32: small, fast, and the same on every platform. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CATEGORIES = ["Doohickey", "Gadget", "Gizmo", "Widget"];
const VENDORS = ["Acme", "Globex", "Initech", "Umbrella", "Hooli", "Vandelay", "Stark", "Wayne"];
const ADJECTIVES = ["Rustic", "Sleek", "Heavy-Duty", "Ergonomic", "Compact", "Durable", "Small"];
const NOUNS = ["Lamp", "Bottle", "Clock", "Knife", "Chair", "Hat", "Bag", "Keyboard"];
const PLACES = [
  ["Austin", "TX"],
  ["Dallas", "TX"],
  ["Seattle", "WA"],
  ["Spokane", "WA"],
  ["Denver", "CO"],
  ["Boston", "MA"],
  ["Miami", "FL"],
  ["Tampa", "FL"],
  ["Portland", "OR"],
  ["Chicago", "IL"],
];
const SOURCES = ["Affiliate", "Facebook", "Google", "Organic", "Twitter"];
const FIRST = ["Ana", "Ben", "Cleo", "Dev", "Eli", "Fay", "Gus", "Hana", "Ivo", "Jun"];
const LAST = ["Abbott", "Brook", "Cruz", "Diaz", "Engel", "Frost", "Gupta", "Hale"];

const DAY = 86_400_000;
const START = Date.UTC(2024, 0, 1);
const DAYS = 731; // 2024-01-01 … 2025-12-31

async function load(conn: DuckDBConnection): Promise<void> {
  const r = rng(20261023);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)] as T;
  const money = (x: number) => Math.round(x * 100) / 100;
  const ts = (from: number, days: number) =>
    new Date(from + Math.floor(r() * days) * DAY + Math.floor(r() * DAY))
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
  const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

  await conn.run(`CREATE SCHEMA "PUBLIC";
    CREATE TABLE "PUBLIC"."PRODUCTS" ("ID" BIGINT PRIMARY KEY, "EAN" VARCHAR, "TITLE" VARCHAR, "CATEGORY" VARCHAR, "VENDOR" VARCHAR, "PRICE" DOUBLE, "RATING" DOUBLE, "CREATED_AT" TIMESTAMP);
    CREATE TABLE "PUBLIC"."PEOPLE" ("ID" BIGINT PRIMARY KEY, "NAME" VARCHAR, "CITY" VARCHAR, "STATE" VARCHAR, "SOURCE" VARCHAR, "CREATED_AT" TIMESTAMP);
    CREATE TABLE "PUBLIC"."ORDERS" ("ID" BIGINT PRIMARY KEY, "USER_ID" BIGINT, "PRODUCT_ID" BIGINT, "SUBTOTAL" DOUBLE, "TAX" DOUBLE, "TOTAL" DOUBLE, "DISCOUNT" DOUBLE, "CREATED_AT" TIMESTAMP, "QUANTITY" INTEGER);
    CREATE TABLE "PUBLIC"."REVIEWS" ("ID" BIGINT PRIMARY KEY, "PRODUCT_ID" BIGINT, "RATING" INTEGER, "CREATED_AT" TIMESTAMP);`);

  const products = Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    ean: String(Math.floor(r() * 1e13)).padStart(13, "0"),
    title: `${pick(ADJECTIVES)} ${pick(NOUNS)}`,
    category: pick(CATEGORIES),
    vendor: pick(VENDORS),
    price: money(10 + r() * 90),
    rating: Math.round((1 + r() * 4) * 10) / 10,
    created: ts(Date.UTC(2023, 0, 1), 365),
  }));
  const people = Array.from({ length: 400 }, (_, i) => {
    const [city, state] = pick(PLACES) as [string, string];
    return {
      id: i + 1,
      name: `${pick(FIRST)} ${pick(LAST)}`,
      city,
      state,
      source: pick(SOURCES),
      created: ts(Date.UTC(2023, 0, 1), 900),
    };
  });
  // A skewed buyer pool: a third of people buy often, a third once or twice, a third never.
  const buyers = people.slice(0, 270).map((p) => p.id);
  const orders = Array.from({ length: 3000 }, (_, i) => {
    const user = r() < 0.7 ? (buyers[Math.floor(r() * 130)] as number) : (pick(buyers) as number);
    const product = pick(products);
    const quantity = 1 + Math.floor(r() * 5);
    const subtotal = money(product.price * quantity);
    const discount = r() < 0.15 ? money(subtotal * 0.1) : null;
    const tax = money((subtotal - (discount ?? 0)) * 0.07);
    return {
      id: i + 1,
      user,
      product: product.id,
      subtotal,
      tax,
      total: money(subtotal - (discount ?? 0) + tax),
      discount,
      created: ts(START, DAYS),
      quantity,
    };
  });
  const reviews = Array.from({ length: 800 }, (_, i) => ({
    id: i + 1,
    product: pick(products).id,
    rating: 1 + Math.floor(r() * 5),
    created: ts(START, DAYS),
  }));

  const insert = async (table: string, rows: string[]) => {
    for (let i = 0; i < rows.length; i += 500) {
      await conn.run(`INSERT INTO "PUBLIC"."${table}" VALUES ${rows.slice(i, i + 500).join(",")}`);
    }
  };
  await insert(
    "PRODUCTS",
    products.map(
      (p) =>
        `(${p.id},${q(p.ean)},${q(p.title)},${q(p.category)},${q(p.vendor)},${p.price},${p.rating},${q(p.created)})`,
    ),
  );
  await insert(
    "PEOPLE",
    people.map(
      (p) => `(${p.id},${q(p.name)},${q(p.city)},${q(p.state)},${q(p.source)},${q(p.created)})`,
    ),
  );
  await insert(
    "ORDERS",
    orders.map(
      (o) =>
        `(${o.id},${o.user},${o.product},${o.subtotal},${o.tax},${o.total},${o.discount ?? "NULL"},${q(o.created)},${o.quantity})`,
    ),
  );
  await insert(
    "REVIEWS",
    reviews.map((v) => `(${v.id},${v.product},${v.rating},${q(v.created)})`),
  );
  // Like a warehouse's default schema: unqualified names resolve to "PUBLIC".
  await conn.run(`SET schema = 'PUBLIC'`);
}
