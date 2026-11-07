// Several databases in one Metabase source become one domain per database.
import { expect, test } from "bun:test";
import type { SourceConfig } from "@s2ac/core";
import { fixtureContext, runSample } from "@s2ac/platforms-shared/testing";
import { metabaseDriver } from "./index.ts";

const BASE = "https://metabase.test";
const table = (id: number, name: string, fieldId: number) => ({
  id,
  name,
  schema: "public",
  display_name: name,
  fields: [{ id: fieldId, name: "amount", base_type: "type/Float", position: 0 }],
});
const responses = {
  [`GET ${BASE}/api/database`]: {
    json: {
      data: [
        { id: 1, name: "Sales DB", engine: "postgres" },
        { id: 2, name: "Support DB", engine: "postgres" },
      ],
    },
  },
  [`GET ${BASE}/api/database/1/metadata`]: { json: { id: 1, tables: [table(10, "orders", 100)] } },
  [`GET ${BASE}/api/database/2/metadata`]: { json: { id: 2, tables: [table(20, "tickets", 200)] } },
  [`GET ${BASE}/api/segment`]: { json: [] },
  [`GET ${BASE}/api/card?f=all`]: {
    json: [
      {
        id: 5,
        name: "Ticket cost",
        type: "metric",
        database_id: 2,
        dataset_query: {
          database: 2,
          type: "native",
          native: { query: "SELECT SUM(amount) FROM tickets" },
        },
      },
    ],
  },
  [`GET ${BASE}/api/measure`]: { status: 404, json: {} },
  [`GET ${BASE}/api/glossary`]: { status: 404, json: {} },
  [`GET ${BASE}/api/dashboard`]: { json: [] },
};
const source: SourceConfig = {
  id: "mb",
  platform: "metabase",
  input: { kind: "api", url: BASE },
  credentials: { api_key: { env: "MB_KEY" } },
};

test("each database is a domain; a native metric takes its card's database", async () => {
  const ctx = fixtureContext({ responses, env: { MB_KEY: "mb_test_key_for_fake_server" } });
  const { problems, normalized } = await runSample(metabaseDriver, source, ctx);
  expect(problems).toEqual([]);
  expect(normalized?.model.datasets.map((d) => [d.id, d.domain])).toEqual([
    ["orders", "Sales DB"],
    ["tickets", "Support DB"],
  ]);
  expect(normalized?.model.metrics.map((m) => [m.id, m.domain])).toEqual([
    ["ticket_cost", "Support DB"],
  ]);
});
