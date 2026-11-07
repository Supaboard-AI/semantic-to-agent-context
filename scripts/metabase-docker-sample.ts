/**
 * Builds the Metabase saved sample from a real Metabase in Docker (docs/plans/platforms.md §9):
 * finishes first-run setup on a fresh container, creates an API key, adds the sample content the
 * hand-written fixture describes (segment, metrics, model, questions, a two-tab dashboard, and a
 * measure and glossary term on 0.59+), then runs scripts/capture-metabase.ts against it.
 *
 * The admin password and API key are random, live only in this process (and the capture's env),
 * and are never printed or written. The container is a throwaway test instance.
 *
 *   docker run -d --name s2ac-metabase -p 127.0.0.1:3300:3000 metabase/metabase:<tag>
 *   bun scripts/metabase-docker-sample.ts [http://127.0.0.1:3300] [fixtures/metabase/docker-sample]
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url = "http://127.0.0.1:3300", out = "fixtures/metabase/docker-sample"] = Bun.argv.slice(2);
// biome-ignore lint/suspicious/noExplicitAny: loose Metabase API payloads in a one-off script
type Json = any;
let auth: Record<string, string> = {};

async function api(method: string, path: string, body?: unknown): Promise<Json> {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { "content-type": "application/json", ...auth },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${method} ${path} → ${response.status}: ${text.slice(0, 300)}`);
  return text === "" ? undefined : JSON.parse(text);
}

async function waitFor<T>(
  what: string,
  probe: () => Promise<T | undefined>,
  seconds = 300,
): Promise<T> {
  for (let i = 0; i < seconds; i += 2) {
    const value = await probe().catch(() => undefined);
    if (value !== undefined) return value;
    await Bun.sleep(2000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ── Setup ──
await waitFor("Metabase to start", async () =>
  (await api("GET", "/api/health")).status === "ok" ? true : undefined,
);
const props = await api("GET", "/api/session/properties");
const version: string = props.version?.tag ?? "unknown";
if (!props["setup-token"] || props["has-user-setup"]) {
  throw new Error("this Metabase is already set up; start a fresh container");
}
const password = `${crypto.randomUUID()}Aa1!`;
const session = await api("POST", "/api/setup", {
  token: props["setup-token"],
  user: {
    email: "admin@s2ac.test",
    password,
    first_name: "s2ac",
    last_name: "test",
    site_name: "s2ac",
  },
  prefs: { site_name: "s2ac", allow_tracking: false },
});
auth = { "x-metabase-session": session.id };
console.log(`Metabase ${version} set up`);

const groups: Json[] = await api("GET", "/api/permissions/group");
const admins = groups.find((g) => g.name === "Administrators");
const key = await api("POST", "/api/api-key", { name: "s2ac capture", group_id: admins?.id });
const apiKey: string = key.unmasked_key;

// ── The Sample Database, synced ──
const db: Json = await waitFor("the Sample Database", async () => {
  const list = await api("GET", "/api/database");
  const found = (list.data ?? list).find((d: Json) => d.is_sample);
  return found;
});
const meta: Json = await waitFor("the Sample Database sync", async () => {
  const m = await api("GET", `/api/database/${db.id}/metadata`);
  const orders = m.tables.find((t: Json) => t.name === "ORDERS");
  return orders?.fields?.length > 0 ? m : undefined;
});
const table = (name: string): Json => meta.tables.find((t: Json) => t.name === name);
const field = (t: string, f: string): number => {
  const found = table(t).fields.find((x: Json) => x.name === f);
  if (!found) throw new Error(`no field ${t}.${f}`);
  return found.id;
};
const ORDERS = table("ORDERS").id;
const ref = (t: string, f: string) => ["field", field(t, f), null];
const viaProduct = (f: string) => [
  "field",
  field("PRODUCTS", f),
  { "source-field": field("ORDERS", "PRODUCT_ID") },
];
const viaUser = (f: string) => [
  "field",
  field("PEOPLE", f),
  { "source-field": field("ORDERS", "USER_ID") },
];
const mbql = (query: Json) => ({
  database: db.id,
  type: "query",
  query: { "source-table": ORDERS, ...query },
});
// Measures take MBQL 5 only: options second, a fresh `lib/uuid` on every clause.
const u = () => ({ "lib/uuid": crypto.randomUUID() });
const f5 = (t: string, f: string) => ["field", u(), field(t, f)];
const mbql5 = (stage: Json) => ({
  "lib/type": "mbql/query",
  database: db.id,
  stages: [{ "lib/type": "mbql.stage/mbql", "source-table": ORDERS, ...stage }],
});
const native = (sql: string) => ({
  database: db.id,
  type: "native",
  native: { query: sql, "template-tags": {} },
});

// ── Content (the hand-written fixture's, with real IDs) ──
const segment = await api("POST", "/api/segment", {
  name: "Large orders",
  description: "Orders over 100.",
  table_id: ORDERS,
  definition: mbql({ filter: [">", ref("ORDERS", "TOTAL"), 100] }),
});
// Metabase refuses some cards (e.g. kinds of metric it doesn't allow); say which and go on.
const card = (
  name: string,
  type: string,
  display: string,
  dataset_query: unknown,
  description?: string,
) =>
  api("POST", "/api/card", {
    name,
    type,
    display,
    dataset_query,
    description,
    visualization_settings: {},
  }).catch((e: Error) => {
    console.log(`refused ${type} "${name}": ${e.message.slice(0, 200)}`);
    return undefined;
  });

const revenue = await card(
  "Revenue",
  "metric",
  "scalar",
  mbql({ aggregation: [["sum", ref("ORDERS", "TOTAL")]] }),
  "Total billed amount of all orders, including tax.",
);
const orderCount = await card(
  "Order count",
  "metric",
  "scalar",
  mbql({ aggregation: [["count"]] }),
);
await card(
  "Average order value",
  "metric",
  "scalar",
  mbql({ aggregation: [["/", ["sum", ref("ORDERS", "TOTAL")], ["count"]]] }),
);
await card(
  "Widget revenue",
  "metric",
  "scalar",
  mbql({
    aggregation: [["sum", ref("ORDERS", "TOTAL")]],
    filter: ["=", viaProduct("CATEGORY"), "Widget"],
  }),
);
await card(
  "Large orders in the last 30 days",
  "metric",
  "scalar",
  mbql({
    aggregation: [["count"]],
    filter: [
      "and",
      ["segment", segment.id],
      ["time-interval", ref("ORDERS", "CREATED_AT"), -30, "day"],
    ],
  }),
);
await card(
  "Repeat customer rate",
  "metric",
  "scalar",
  native(
    'SELECT CAST(COUNT(CASE WHEN n > 1 THEN 1 END) AS DOUBLE) / COUNT(*) AS "rate"\nFROM (SELECT "USER_ID", COUNT(*) AS n FROM "PUBLIC"."ORDERS" GROUP BY "USER_ID")',
  ),
  "Share of customers with more than one order.",
);
const clv = await card(
  "Customer lifetime value",
  "model",
  "table",
  native(
    'SELECT "USER_ID", SUM("TOTAL") AS "LIFETIME_VALUE"\nFROM "PUBLIC"."ORDERS"\nGROUP BY "USER_ID"',
  ),
  "Total spend per customer.",
);
const byCategory = await card(
  "Revenue by product category",
  "question",
  "bar",
  mbql({ aggregation: [["metric", revenue.id]], breakout: [viaProduct("CATEGORY")] }),
);
const bySource = await card(
  "Orders by customer source",
  "question",
  "row",
  mbql({ aggregation: [["metric", orderCount.id]], breakout: [viaUser("SOURCE")] }),
);
const recent = await card(
  "Recent orders",
  "question",
  "table",
  mbql({ "order-by": [["desc", ref("ORDERS", "CREATED_AT")]], limit: 10 }),
);

// Data Studio (0.59+): optional, so older images still produce a sample. A measure's stage holds
// only its aggregation (0.65 refuses filters there); filters belong in segments.
const measure = {
  name: "Order revenue",
  description: "Sum of order totals.",
  table_id: ORDERS,
};
await api("POST", "/api/measure", {
  ...measure,
  definition: mbql5({ aggregation: [["sum", u(), f5("ORDERS", "TOTAL")]] }),
}).catch((e: Error) => console.log(`skipped measure: ${e.message.slice(0, 400)}`));
await api("POST", "/api/glossary", {
  term: "AOV",
  definition: "Average order value: revenue divided by the number of orders.",
}).catch((e: Error) => console.log(`skipped glossary: ${e.message.slice(0, 200)}`));

const dashboard = await api("POST", "/api/dashboard", {
  name: "Sales overview",
  description: "Revenue and orders at a glance.",
});
const created = (await api("GET", "/api/dashboard")) as Json[];
if (!created.some((d) => d.id === dashboard.id)) throw new Error("dashboard not listed");
const date = ["dimension", ref("ORDERS", "CREATED_AT")];
await api("PUT", `/api/dashboard/${dashboard.id}`, {
  tabs: [
    { id: -1, name: "Overview" },
    { id: -2, name: "Orders" },
  ],
  parameters: [
    { id: "p1", name: "Category", slug: "category", type: "string/=", sectionId: "string" },
    { id: "p2", name: "Order date", slug: "order_date", type: "date/relative", sectionId: "date" },
  ],
  dashcards: [
    {
      id: -1,
      card_id: revenue.id,
      dashboard_tab_id: -1,
      row: 0,
      col: 0,
      size_x: 6,
      size_y: 3,
      parameter_mappings: [{ parameter_id: "p2", card_id: revenue.id, target: date }],
    },
    {
      id: -2,
      card_id: byCategory.id,
      dashboard_tab_id: -1,
      row: 0,
      col: 6,
      size_x: 12,
      size_y: 6,
      visualization_settings: { "card.title": "Revenue by category" },
      parameter_mappings: [
        {
          parameter_id: "p1",
          card_id: byCategory.id,
          target: ["dimension", viaProduct("CATEGORY")],
        },
        { parameter_id: "p2", card_id: byCategory.id, target: date },
      ],
    },
    {
      id: -3,
      card_id: null,
      dashboard_tab_id: -1,
      row: 3,
      col: 0,
      size_x: 6,
      size_y: 3,
      visualization_settings: {
        virtual_card: {
          display: "text",
          name: null,
          archived: false,
          dataset_query: {},
          visualization_settings: {},
        },
        text: "Totals include tax.",
      },
    },
    { id: -4, card_id: recent.id, dashboard_tab_id: -2, row: 0, col: 0, size_x: 24, size_y: 8 },
    { id: -5, card_id: bySource.id, dashboard_tab_id: -2, row: 8, col: 0, size_x: 12, size_y: 6 },
    { id: -6, card_id: clv.id, dashboard_tab_id: -2, row: 8, col: 12, size_x: 12, size_y: 6 },
  ],
});
console.log("sample content created");

// ── Capture, with the key only in the child's env ──
const dir = await mkdtemp(join(tmpdir(), "s2ac-capture-"));
const config = join(dir, "s2ac.config.yaml");
await writeFile(
  config,
  `version: 1\nsources:\n  - id: sample\n    platform: metabase\n    url: ${url}\n    credentials:\n      api_key: { env: METABASE_API_KEY }\n`,
);
const capture = Bun.spawn(["bun", "scripts/capture-metabase.ts", "--config", config, out], {
  env: { ...Bun.env, METABASE_API_KEY: apiKey },
  stdout: "inherit",
  stderr: "inherit",
});
const code = await capture.exited;
await Bun.write(join(out, "VERSION"), `${version}\n`);
process.exit(code);
