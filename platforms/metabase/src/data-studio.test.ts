// Data Studio (0.59+): measures (stored only as MBQL 5) and the glossary, on top of the saved
// Sample Database. Shapes from Metabase master (`measures/api.clj`, `glossary/api.clj`), read
// 2026-11-06; not yet seen on a real instance.
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { SourceConfig } from "@s2ac/core";
import { bodyKey, fixtureContext, loadResponses, runSample } from "@s2ac/platforms-shared/testing";
import { metabaseDriver } from "./index.ts";

const SAMPLE = join(import.meta.dir, "../../../fixtures/metabase/sample-database");
const BASE = "https://metabase.test";
const total = ["field", { "lib/uuid": "f1", "base-type": "type/Float" }, 13];
const definition = {
  "lib/type": "mbql/query",
  database: 1,
  stages: [
    {
      "lib/type": "mbql.stage/mbql",
      "source-table": 2,
      aggregation: [["sum", { "lib/uuid": "a1" }, total]],
      filters: [[">", { "lib/uuid": "c1" }, total, 100]],
    },
  ],
};
const twoStages = {
  ...definition,
  stages: [...definition.stages, { "lib/type": "mbql.stage/mbql" }],
};
const source: SourceConfig = {
  id: "sample",
  platform: "metabase",
  input: { kind: "api", url: BASE },
  credentials: { api_key: { env: "MB_KEY" } },
};

test("measures become metrics and glossary terms reach the model", async () => {
  const responses = {
    ...(await loadResponses(SAMPLE)),
    [`GET ${BASE}/api/measure`]: {
      json: [
        {
          id: 7,
          name: "Large order revenue",
          description: "Revenue from orders over 100.",
          table_id: 2,
          definition,
          archived: false,
          creator_id: 1,
        },
        { id: 8, name: "Nested measure", table_id: 2, definition: twoStages, archived: false },
      ],
    },
    [`GET ${BASE}/api/glossary`]: {
      json: {
        data: [
          {
            id: 3,
            term: "AOV",
            definition: "Average order value.",
            creator: { email: "a@b.test" },
          },
        ],
        can_write: false,
      },
    },
    [`POST ${BASE}/api/dataset/native ${bodyKey(JSON.stringify(definition))}`]: {
      json: { query: 'SELECT SUM("TOTAL") FROM "ORDERS" WHERE "TOTAL" > 100' },
    },
    [`POST ${BASE}/api/dataset/native ${bodyKey(JSON.stringify(twoStages))}`]: {
      status: 400,
      json: {},
    },
  };
  const ctx = fixtureContext({ responses, env: { MB_KEY: "mb_test_key_for_fake_server" } });
  const { problems, normalized, raw } = await runSample(metabaseDriver, source, ctx);
  expect(problems).toEqual([]);
  expect(JSON.stringify(raw)).not.toContain("a@b.test");

  const model = normalized?.model;
  const large = model?.metrics.find((m) => m.origin?.key === "measure:7");
  expect(large).toMatchObject({
    id: "large_order_revenue",
    dataset: "orders",
    description: "Revenue from orders over 100.",
    native_query: { language: "sql", origin: "bi_compiled", dialect: "h2" },
    ir: {
      op: "aggregate",
      agg: "sum",
      dataset: "orders",
      expr: { op: "field", field: "orders.total" },
      filter: {
        op: "compare",
        field: "orders.total",
        cmp: "gt",
        value: { op: "literal", value: 100 },
      },
    },
  });
  // Existing metric IDs don't move when measures arrive.
  expect(model?.metrics.find((m) => m.origin?.key === "card:12")?.id).toBe("revenue");
  expect(model?.glossary).toEqual([
    {
      term: "AOV",
      definition: "Average order value.",
      synonyms: [],
      origin: { key: "glossary:3" },
    },
  ]);
  const codes = [...(raw.gaps ?? []), ...(normalized?.report.entries ?? [])].map((e) => [
    e.code,
    e.object.name,
  ]);
  expect(codes).toContainEqual(["mb.mbql5", "Nested measure"]);
  expect(codes).toContainEqual(["mb.http_error", "Nested measure"]);
  expect(codes.map(([c]) => c)).not.toContain("mb.no_data_studio");
});
