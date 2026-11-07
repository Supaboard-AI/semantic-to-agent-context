import { expect, test } from "bun:test";
import type { FieldRef, Predicate } from "@s2ac/core";
import { legacyFromMbql5, Mbql } from "./mbql.ts";

const FIELDS: Record<number, FieldRef> = { 13: "orders.total", 29: "products.category" };
const large: Predicate = {
  op: "compare",
  field: "orders.total",
  cmp: "gt",
  value: { op: "literal", value: 100 },
};

const mbql = () =>
  new Mbql({
    field: (id) => FIELDS[id],
    namedField: (name) => (name === "LIFETIME_VALUE" ? "clv.lifetime_value" : undefined),
    segment: (id) => (id === 1 ? large : undefined),
    metric: (id) => (id === 12 ? "revenue" : undefined),
  });
const total = ["field", 13, null];
const category = ["field", 29, { "source-field": 11 }];

test("conditional aggregations become filtered aggregates", () => {
  expect(mbql().aggregation(["count-where", ["segment", 1]], "orders")).toEqual({
    op: "aggregate",
    agg: "count_rows",
    dataset: "orders",
    filter: large,
  });
  expect(mbql().aggregation(["share", ["=", category, "Widget"]], "orders")).toMatchObject({
    op: "divide",
    numerator: { agg: "count_rows", filter: { op: "compare", cmp: "eq" } },
    denominator: { agg: "count_rows" },
  });
  expect(mbql().aggregation(["percentile", total, 0.9], "orders")).toMatchObject({
    agg: "percentile",
    p: 0.9,
  });
});

test("filters map to predicates; several values become `in`", () => {
  const m = mbql();
  expect(m.predicate(["!=", category, "Widget", "Gizmo"])).toEqual({
    op: "not",
    arg: {
      op: "in",
      field: "products.category",
      values: [
        { op: "literal", value: "Widget" },
        { op: "literal", value: "Gizmo" },
      ],
    },
  });
  expect(m.predicate(["between", total, 10, 20])).toMatchObject({ op: "between" });
  expect(m.predicate(["not-null", total])).toEqual({
    op: "not",
    arg: { op: "is_null", field: "orders.total" },
  });
  expect(m.predicate(["contains", category, "dg", { "case-sensitive": false }])).toEqual({
    op: "text",
    field: "products.category",
    match: "contains",
    value: "dg",
    case_sensitive: false,
  });
  expect(m.reasons).toEqual([]);
});

test("a metric card's filter wraps a referenced metric in its filter context", () => {
  expect(
    mbql().metric({ aggregation: [["metric", 12]], filter: ["segment", 1] }, "orders"),
  ).toEqual({
    op: "in_context",
    modifiers: [{ op: "set_filter", predicate: large, mode: "intersect" }],
    of: { op: "metric", metric: "revenue" },
  });
});

test("columns of a model card resolve by name", () => {
  expect(mbql().aggregation(["sum", ["field", "LIFETIME_VALUE", {}]], "clv")).toEqual({
    op: "aggregate",
    agg: "sum",
    dataset: "clv",
    expr: { op: "field", field: "clv.lifetime_value" },
  });
});

test("time-interval becomes a relative period, desugared the way Metabase does", () => {
  const period = (n: unknown, unit: string, options?: unknown) =>
    mbql().predicate(["time-interval", total, n, unit, ...(options ? [options] : [])]);
  const range = (p: Predicate) => (p.op === "relative_period" ? [p.period, p.start, p.end] : p);
  expect(range(period(-30, "day"))).toEqual(["day", -30, -1]);
  expect(range(period(-30, "day", { "include-current": true }))).toEqual(["day", -30, 0]);
  expect(range(period(3, "month"))).toEqual(["month", 1, 3]);
  expect(range(period(3, "month", { "include-current": true }))).toEqual(["month", 0, 3]);
  expect(range(period("current", "quarter"))).toEqual(["quarter", 0, 0]);
  expect(range(period("last", "year"))).toEqual(["year", -1, -1]);
  expect(period(-2, "hour")).toMatchObject({
    op: "opaque",
    reason: 'time-interval in "hour" is not mapped',
  });
});

test("relative-datetime comparisons become open-ended or closed relative periods", () => {
  const rd = (n: unknown, unit?: string) => ["relative-datetime", n, ...(unit ? [unit] : [])];
  const p = (clause: unknown[]) => {
    const r = mbql().predicate(clause);
    return r.op === "relative_period" ? [r.period, r.start, r.end] : r;
  };
  expect(p([">=", total, rd(-30, "day")])).toEqual(["day", -30, undefined]);
  expect(p([">", total, rd(-30, "day")])).toEqual(["day", -29, undefined]);
  expect(p(["<", total, rd(0, "month")])).toEqual(["month", undefined, -1]);
  expect(p(["<=", total, rd(0, "month")])).toEqual(["month", undefined, 0]);
  expect(p(["=", total, rd(-1, "year")])).toEqual(["year", -1, -1]);
  expect(p(["between", total, rd(-3, "week"), rd(-1, "week")])).toEqual(["week", -3, -1]);
  // "current" takes the field's unit.
  expect(p(["=", ["field", 13, { "temporal-unit": "month" }], rd("current")])).toEqual([
    "month",
    0,
    0,
  ]);
  expect(mbql().predicate(["!=", total, rd(0, "day")])).toMatchObject({
    op: "not",
    arg: { op: "relative_period", start: 0, end: 0 },
  });
  expect(mbql().predicate([">", total, rd(-2, "hour")])).toMatchObject({ op: "opaque" });
  expect(
    mbql().predicate([">", ["field", 13, { "temporal-unit": "month" }], rd(-30, "day")]),
  ).toMatchObject({
    op: "opaque",
    reason: "relative-datetime compared with a field in another unit",
  });
  expect(mbql().predicate(["between", total, rd(-3, "day"), "2026-01-01"])).toMatchObject({
    op: "opaque",
  });
});

test("relative-time-interval is a time-interval shifted by its offset when the units match", () => {
  const p = mbql().predicate(["relative-time-interval", total, -3, "month", -12, "month"]);
  expect(p).toEqual({
    op: "relative_period",
    field: "orders.total",
    period: "month",
    start: -15,
    end: -13,
  });
  expect(
    mbql().predicate(["relative-time-interval", total, 2, "quarter", 4, "quarter"]),
  ).toMatchObject({ start: 5, end: 6 });
  expect(mbql().predicate(["relative-time-interval", total, -7, "day", -1, "year"])).toMatchObject({
    op: "opaque",
  });
});

test("anything unmapped becomes an opaque node with its reason", () => {
  const m = mbql();
  const ir = m.metric(
    { aggregation: [["sum", total]], filter: ["time-interval", ["field", 16, null], -30, "day"] },
    "orders",
  );
  expect(ir).toMatchObject({ op: "aggregate", filter: { op: "opaque" } });
  expect(m.reasons).toEqual(['filter "time-interval" on an unknown field']);
  expect(mbql().metric({ aggregation: [["count"], ["sum", total]] }, "orders")).toMatchObject({
    op: "opaque",
    reason: "a metric needs exactly one aggregation",
  });
});

test("a one-stage MBQL 5 query reads as legacy MBQL; options move to where legacy keeps them", () => {
  const u = { "lib/uuid": "x" };
  const field = (id: number, opts = {}) => [
    "field",
    { ...u, "base-type": "type/Text", ...opts },
    id,
  ];
  expect(
    legacyFromMbql5({
      stages: [
        {
          "source-table": 2,
          aggregation: [["count", u]],
          filters: [
            ["contains", { ...u, "case-sensitive": false }, field(29), "dg"],
            ["time-interval", u, field(13, { "temporal-unit": "day" }), -30, "day"],
            ["segment", u, 1],
          ],
        },
      ],
    }),
  ).toEqual({
    "source-table": 2,
    aggregation: [["count"]],
    filter: [
      "and",
      ["contains", ["field", 29, null], "dg", { "case-sensitive": false }],
      ["time-interval", ["field", 13, { "temporal-unit": "day" }], -30, "day"],
      ["segment", 1],
    ],
  });
  expect(legacyFromMbql5({ stages: [{ "source-card": 5 }] })).toEqual({
    "source-table": "card__5",
  });
  expect(legacyFromMbql5({ stages: [{ "source-query": {} }] })).toBeUndefined();
  expect(legacyFromMbql5({ stages: [{ "source-table": 1 }, {}] })).toBeUndefined();
});

test("MBQL 5 details from Metabase 0.65: `in`, sort by aggregation uuid, later stages", () => {
  const agg = ["sum", { "lib/uuid": "a-1" }, ["field", { "lib/uuid": "f" }, 13]];
  const query = {
    stages: [
      {
        "source-table": 2,
        aggregation: [["count", { "lib/uuid": "a-0" }], agg],
        "order-by": [["desc", { "lib/uuid": "o" }, ["aggregation", { "lib/uuid": "r" }, "a-1"]]],
        filters: [
          ["in", { "lib/uuid": "i" }, ["field", { "lib/uuid": "g" }, 29], "Widget", "Gizmo"],
        ],
      },
      { filters: [[">", { "lib/uuid": "x" }, ["field", { "lib/uuid": "y" }, "sum"], 10]] },
    ],
  };
  expect(legacyFromMbql5(query)).toBeUndefined();
  const first = legacyFromMbql5(query, { firstStage: true });
  expect(first?.["order-by"]).toEqual([["desc", ["aggregation", 1]]]);
  expect(mbql().predicate(first?.["filter"])).toMatchObject({
    op: "in",
    field: "products.category",
  });
  expect(mbql().predicate(["not-in", ["field", 29, null], "Widget"])).toMatchObject({
    op: "compare",
    cmp: "ne",
  });
});
