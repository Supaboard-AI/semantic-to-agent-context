import { describe, expect, test } from "bun:test";
import type { AggregateNode, FieldRef, IrExpr, Predicate } from "@s2ac/core";
import { parseCalc } from "./parser.ts";
import { CalcToIr, type Resolved } from "./to-ir.ts";

const FIELDS: Record<string, Resolved> = {
  sales: { kind: "field", ref: "orders.sales" },
  profit: { kind: "field", ref: "orders.profit" },
  discount: { kind: "field", ref: "orders.discount" },
  region: { kind: "field", ref: "orders.region" },
  customer: { kind: "field", ref: "orders.customer_id" },
  manager: { kind: "field", ref: "customers.manager" },
  "profit ratio": { kind: "metric", id: "profit_ratio" },
  "top n": { kind: "parameter", id: "top_n" },
};

function mapper(): CalcToIr {
  return new CalcToIr({ resolve: (name) => FIELDS[name.toLowerCase()] });
}

function parse(text: string) {
  const r = parseCalc(text);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

const metric = (text: string): IrExpr => mapper().metric(parse(text));
const row = (text: string): IrExpr => mapper().row(parse(text));
const sum = (field: FieldRef): AggregateNode => ({
  op: "aggregate",
  agg: "sum",
  dataset: "orders",
  expr: { op: "field", field },
});

describe("CalcToIr", () => {
  test("aggregations, ratios and metric references", () => {
    expect(metric("SUM([Sales])")).toEqual(sum("orders.sales"));
    expect(metric("COUNTD([Customer])")).toMatchObject({ agg: "count_distinct" });
    expect(metric("PERCENTILE([Sales], 0.9)")).toMatchObject({ agg: "percentile", p: 0.9 });
    expect(metric("STDEVP([Sales])")).toMatchObject({ agg: "stddev_pop" });
    expect(metric("SUM([Profit]) / SUM([Sales])")).toEqual({
      op: "divide",
      numerator: sum("orders.profit"),
      denominator: sum("orders.sales"),
      on_zero: "null",
    });
    expect(metric("[Profit Ratio] * 100")).toEqual({
      op: "multiply",
      args: [
        { op: "metric", metric: "profit_ratio" },
        { op: "literal", value: 100 },
      ],
    });
    expect(metric("ZN(SUM([Sales]))")).toEqual({
      op: "function",
      name: "coalesce",
      args: [sum("orders.sales"), { op: "literal", value: 0 }],
    });
  });

  test("an aggregate of IF … END keeps only the rows where the condition holds", () => {
    expect(metric("SUM(IF [Discount] > 0 THEN [Sales] END)")).toEqual({
      ...sum("orders.sales"),
      filter: {
        op: "compare",
        field: "orders.discount",
        cmp: "gt",
        value: { op: "literal", value: 0 },
      },
    });
  });

  test("FIXED removes filters around at_grain; INCLUDE and EXCLUDE only change the grain", () => {
    expect(metric("{FIXED [Customer] : SUM([Sales])}")).toEqual({
      op: "in_context",
      modifiers: [{ op: "remove_filters", scope: "all" }],
      of: {
        op: "at_grain",
        mode: "fixed",
        fields: ["orders.customer_id"],
        of: sum("orders.sales"),
      },
    });
    expect(metric("{INCLUDE [Customer] : SUM([Sales])}")).toEqual({
      op: "at_grain",
      mode: "include",
      fields: ["orders.customer_id"],
      of: sum("orders.sales"),
    });
    expect(metric("{SUM([Sales])}")).toMatchObject({ of: { mode: "fixed", fields: [] } });
  });

  test("table calculations and unknown functions are opaque, with a reason", () => {
    const m = mapper();
    expect(m.metric(parse("RUNNING_SUM(SUM([Sales]))"))).toMatchObject({ op: "opaque" });
    expect(m.metric(parse("WINDOW_AVG(SUM([Sales]))"))).toMatchObject({ op: "opaque" });
    expect(m.metric(parse("RAWSQL_REAL('x')"))).toMatchObject({ op: "opaque" });
    expect(m.reasons).toHaveLength(3);
    expect(m.reasons[0]).toContain("table calculation");
  });

  test("row level: arithmetic, IF and booleans", () => {
    expect(row("[Sales] / (1 - [Discount])")).toMatchObject({ op: "divide", on_zero: "null" });
    expect(row("IIF([Region] = 'East', 1, 0)")).toEqual({
      op: "if",
      condition: {
        op: "compare",
        field: "orders.region",
        cmp: "eq",
        value: { op: "literal", value: "East" },
      },
      when_true: { op: "literal", value: 1 },
      when_false: { op: "literal", value: 0 },
    });
    expect(row("[Sales] >= [Top N]")).toEqual({
      op: "if",
      condition: {
        op: "compare",
        field: "orders.sales",
        cmp: "gte",
        value: { op: "parameter", parameter: "top_n" },
      },
      when_true: { op: "literal", value: true },
      when_false: { op: "literal", value: false },
    });
    expect(row("SUM([Sales])")).toMatchObject({ op: "opaque" });
  });

  test("user functions become current_user; ISMEMBEROF stays opaque", () => {
    const p: Predicate = mapper().rowPredicate(parse("[Manager] = USERNAME()"));
    expect(p).toEqual({
      op: "compare",
      field: "customers.manager",
      cmp: "eq",
      value: { op: "current_user", attribute: "username" },
    });
    expect(mapper().rowPredicate(parse("ISMEMBEROF('Managers')"))).toMatchObject({ op: "opaque" });
  });

  test("predicates: IN, AND/OR, NOT, text and null tests", () => {
    const p = (text: string) => mapper().rowPredicate(parse(text));
    expect(p("[Region] IN ('East', 'West')")).toMatchObject({ op: "in", values: [{}, {}] });
    expect(p("[Region] = 'East' AND [Sales] > 0 AND [Profit] > 0")).toMatchObject({
      op: "and",
      args: [{}, {}, {}],
    });
    expect(p("NOT ISNULL([Region])")).toEqual({
      op: "not",
      arg: { op: "is_null", field: "orders.region" },
    });
    expect(p("CONTAINS([Region], 'st')")).toMatchObject({
      op: "text",
      match: "contains",
      case_sensitive: true,
    });
    expect(p("100 < [Sales]")).toMatchObject({ op: "compare", cmp: "gt" });
  });

  test("isAggregate tells metrics from row-level calculations", () => {
    const m = mapper();
    expect(m.isAggregate(parse("SUM([Sales])"))).toBe(true);
    expect(m.isAggregate(parse("[Profit Ratio] > 0.1"))).toBe(true);
    expect(m.isAggregate(parse("{FIXED [Customer] : MIN([Sales])}"))).toBe(true);
    expect(m.isAggregate(parse("[Sales] * 2"))).toBe(false);
    expect(m.isAggregate(parse("MAX([Sales], [Profit])"))).toBe(false);
  });
});
