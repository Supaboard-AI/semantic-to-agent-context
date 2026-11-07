// The MongoDB path on a small saved sample: a `mongo` database, an MBQL metric compiled to a
// pipeline, and a native pipeline metric. Shapes follow docs/research/platforms/metabase.md;
// replace with a capture once a real Mongo-backed Metabase is available.
import { expect, test } from "bun:test";
import type { SourceConfig } from "@s2ac/core";
import { fixtureContext, runSample } from "@s2ac/platforms-shared/testing";
import { metabaseDriver } from "./index.ts";

const BASE = "https://metabase.test";
const status = ["field", 103, null];
const pipeline = [
  { $match: { status: { $eq: "paid" } } },
  { $group: { _id: null, sum: { $sum: "$total" } } },
];
const nativePipeline = '[{"$group": {"_id": "$customer_id"}}, {"$count": "customers"}]';

const responses = {
  [`GET ${BASE}/api/database`]: {
    json: {
      data: [
        {
          id: 2,
          name: "Shop",
          engine: "mongo",
          details: { host: "mongo.internal", dbname: "shop", pass: "x" },
        },
      ],
    },
  },
  [`GET ${BASE}/api/database/2/metadata`]: {
    json: {
      id: 2,
      tables: [
        {
          id: 10,
          name: "orders",
          schema: null,
          display_name: "Orders",
          entity_type: "entity/TransactionTable",
          fields: [
            {
              id: 101,
              name: "_id",
              base_type: "type/MongoBSONID",
              semantic_type: "type/PK",
              position: 0,
            },
            { id: 102, name: "total", base_type: "type/Float", position: 1 },
            {
              id: 103,
              name: "status",
              base_type: "type/Text",
              semantic_type: "type/Category",
              position: 2,
            },
            { id: 104, name: "created_at", base_type: "type/Instant", position: 3 },
          ],
        },
      ],
    },
  },
  [`GET ${BASE}/api/segment`]: { json: [] },
  [`GET ${BASE}/api/measure`]: { json: [] },
  [`GET ${BASE}/api/glossary`]: { json: { data: [] } },
  [`GET ${BASE}/api/dashboard`]: { json: [] },
  [`GET ${BASE}/api/card?f=all`]: {
    json: [
      {
        id: 1,
        name: "Paid revenue",
        type: "metric",
        database_id: 2,
        dataset_query: {
          database: 2,
          type: "query",
          query: {
            "source-table": 10,
            aggregation: [["sum", ["field", 102, null]]],
            filter: ["=", status, "paid"],
          },
        },
        result_metadata: [{ name: "sum", base_type: "type/Float", semantic_type: "type/Currency" }],
      },
      {
        id: 2,
        name: "Customers with orders",
        type: "metric",
        database_id: 2,
        dataset_query: {
          database: 2,
          type: "native",
          native: { query: nativePipeline, collection: "orders" },
        },
      },
    ],
  },
  // Metabase returns the compiled pipeline as JSON, with its collection.
  [`POST ${BASE}/api/dataset/native`]: {
    json: { query: pipeline, collection: "orders", params: null },
  },
};

const source: SourceConfig = {
  id: "shop",
  platform: "metabase",
  input: { kind: "api", url: BASE },
  credentials: { api_key: { env: "MB_KEY" } },
};

test("a Mongo-backed Metabase keeps pipelines as MongoDB native queries", async () => {
  const ctx = fixtureContext({ responses, env: { MB_KEY: "mb_test_key_for_fake_server" } });
  const { problems, normalized, raw } = await runSample(metabaseDriver, source, ctx);
  expect(problems).toEqual([]);
  expect(JSON.stringify(raw)).not.toContain('"pass"');
  const model = normalized?.model;
  expect(model?.datasources).toEqual([
    {
      id: "shop",
      name: "Shop",
      kind: "mongodb",
      host: "mongo.internal",
      database: "shop",
      mode: "direct",
      origin: { key: "database:2" },
    },
  ]);
  expect(model?.datasets[0]?.binding).toEqual({
    status: "bound",
    datasource: "shop",
    table: "orders",
  });

  const [native, paid] = model?.metrics ?? [];
  expect(paid?.ir).toEqual({
    op: "aggregate",
    agg: "sum",
    dataset: "orders",
    expr: { op: "field", field: "orders.total" },
    filter: {
      op: "compare",
      field: "orders.status",
      cmp: "eq",
      value: { op: "literal", value: "paid" },
    },
  });
  expect(paid?.native_query).toEqual({
    language: "mongodb",
    text: JSON.stringify(pipeline),
    origin: "bi_compiled",
    collection: "orders",
  });
  expect(native?.native_query).toEqual({
    language: "mongodb",
    text: nativePipeline,
    origin: "source",
    collection: "orders",
  });
  expect(native?.expressions).toEqual([{ dialect: "mongodb", expression: nativePipeline }]);
  expect(normalized?.report.entries.map((e) => e.message)).toEqual([
    "a native MongoDB metric: kept as its query, with no IR",
  ]);
});
