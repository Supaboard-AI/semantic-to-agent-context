import { expect, test } from "bun:test";
import type { FieldRef, Predicate } from "@s2ac/core";
import { Mbql } from "./mbql.ts";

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
