import { describe, expect, test } from "bun:test";
import { type FieldRef, type MetricExpr, slugify } from "@s2ac/core";
import { salesModel } from "@s2ac/core/testing";
import { parseDax } from "./parser.ts";
import { type DaxIrOptions, type DaxScope, DaxToIr, distinctCountWithBlank } from "./to-ir.ts";

/** Resolves names against the hand-built Sales model, the way normalize resolves them. */
function salesScope(): DaxScope {
  const model = salesModel();
  return {
    table: (name) => model.datasets.find((d) => d.name.toLowerCase() === name.toLowerCase())?.id,
    column: (table, name) => {
      const d = model.datasets.find((x) => x.name.toLowerCase() === table.toLowerCase());
      const f = d?.fields.find((x) => x.name.toLowerCase() === name.toLowerCase());
      return d && f ? (`${d.id}.${f.id}` as FieldRef) : undefined;
    },
    measure: (name) => model.metrics.find((m) => m.name.toLowerCase() === name.toLowerCase())?.id,
  };
}

function map(dax: string, options: DaxIrOptions = {}) {
  const parsed = parseDax(dax);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const mapper = new DaxToIr(salesScope(), options);
  return { ir: mapper.metric(parsed.value), reasons: mapper.reasons };
}

const ref = (metric: string): MetricExpr => ({ op: "metric", metric });

test("every metric and calculation item of the hand-built Sales model maps to its IR", () => {
  const model = salesModel();
  const checked: string[] = [];
  for (const metric of model.metrics) {
    const text = metric.expressions[0]?.expression ?? "";
    if (text.includes("…") || metric.ir.op === "opaque") continue;
    expect({ id: metric.id, ...map(text) }).toEqual({ id: metric.id, ir: metric.ir, reasons: [] });
    checked.push(metric.id);
  }
  for (const item of model.calculation_groups.flatMap((g) => g.items)) {
    const text = item.expressions[0]?.expression ?? "";
    expect(map(text, { selectedMeasure: true })).toEqual({ ir: item.ir, reasons: [] });
  }
  expect(checked.length).toBeGreaterThan(12);
});

describe("aggregations", () => {
  test("DISTINCTCOUNT counts BLANK as a value; DISTINCTCOUNTNOBLANK does not", () => {
    expect(map("DISTINCTCOUNT(Sales[CustomerKey])").ir).toEqual(
      distinctCountWithBlank("sales", "sales.customer_key"),
    );
    expect(map("DISTINCTCOUNTNOBLANK(Sales[CustomerKey])").ir).toEqual({
      op: "aggregate",
      agg: "count_distinct",
      dataset: "sales",
      expr: { op: "field", field: "sales.customer_key" },
    });
  });

  test("COUNTROWS(FILTER(...)) and SUMX(FILTER(...)) keep the row filter", () => {
    expect(map("COUNTROWS(FILTER(Sales, Sales[Quantity] >= 10))").ir).toEqual({
      op: "aggregate",
      agg: "count_rows",
      dataset: "sales",
      filter: {
        op: "compare",
        field: "sales.quantity",
        cmp: "gte",
        value: { op: "literal", value: 10 },
      },
    });
    expect(map("SUMX(FILTER(Sales, Sales[Quantity] > 1), [Quantity])").ir).toMatchObject({
      op: "aggregate",
      agg: "sum",
      expr: { op: "field", field: "sales.quantity" },
      filter: { op: "compare", cmp: "gt" },
    });
  });

  test("a measure inside an iterator over rows is a context transition, so opaque", () => {
    const { ir, reasons } = map("SUMX(Sales, [Sales Amount])");
    expect(ir).toMatchObject({ op: "aggregate", expr: { op: "opaque" } });
    expect(reasons).toEqual(["a measure inside a row expression (context transition)"]);
  });
});

describe("filter context", () => {
  test("REMOVEFILTERS / ALL / ALLEXCEPT / ALLSELECTED scopes", () => {
    const mods = (dax: string) => {
      const { ir } = map(`CALCULATE([Sales Amount], ${dax})`);
      return ir.op === "in_context" ? ir.modifiers : ir;
    };
    expect(mods("ALL(Product)")).toEqual([
      { op: "remove_filters", scope: "dataset", dataset: "product" },
    ]);
    expect(mods("REMOVEFILTERS(Product[Color], Product[Brand])")).toEqual([
      { op: "remove_filters", scope: "fields", fields: ["product.color", "product.brand"] },
    ]);
    expect(mods("ALLEXCEPT(Product, Product[Brand])")).toEqual([
      {
        op: "remove_filters",
        scope: "dataset_except",
        dataset: "product",
        except: ["product.brand"],
      },
    ]);
    expect(mods("ALLSELECTED()")).toEqual([
      { op: "remove_filters", keep_visual_selection: true, scope: "all" },
    ]);
    expect(mods('KEEPFILTERS(Product[Color] IN {"Red", "Blue"})')).toEqual([
      {
        op: "set_filter",
        mode: "intersect",
        predicate: {
          op: "in",
          field: "product.color",
          values: [
            { op: "literal", value: "Red" },
            { op: "literal", value: "Blue" },
          ],
        },
      },
    ]);
  });

  test("a filter that is not a column test stays opaque", () => {
    expect(map("CALCULATE([Sales Amount], FILTER(ALL(Product), [Margin] > 0))")).toMatchObject({
      ir: { op: "opaque" },
      reasons: ["a CALCULATE filter is not mapped"],
    });
  });
});

describe("time intelligence", () => {
  const t = (dax: string) => map(`CALCULATE([Sales Amount], ${dax})`).ir;
  test("shifts, parallel periods, to-date and rolling windows", () => {
    expect(t("DATEADD('Calendar'[Date], -1, MONTH)")).toMatchObject({
      op: "time",
      transform: { kind: "shift", period: "month", offset: -1 },
    });
    expect(t("PARALLELPERIOD('Calendar'[Date], -1, QUARTER)")).toMatchObject({
      transform: { kind: "parallel_period", period: "quarter", offset: -1 },
    });
    expect(t("PREVIOUSYEAR('Calendar'[Date])")).toMatchObject({
      transform: { kind: "parallel_period", period: "year", offset: -1 },
    });
    expect(t("DATESYTD('Calendar'[Date], \"6/30\")")).toMatchObject({
      transform: { kind: "to_date", period: "year", year_end: "06-30" },
    });
    expect(t("DATESINPERIOD('Calendar'[Date], MAX('Calendar'[Date]), -12, MONTH)")).toEqual({
      op: "time",
      time_field: "calendar.date",
      transform: { kind: "rolling", period: "month", count: 12 },
      of: ref("sales_amount"),
    });
    expect(map("TOTALQTD([Sales Amount], 'Calendar'[Date])").ir).toMatchObject({
      transform: { kind: "to_date", period: "quarter" },
    });
  });

  test("time filter plus another filter: time outside, modifiers inside", () => {
    expect(t("SAMEPERIODLASTYEAR('Calendar'[Date]), REMOVEFILTERS(Product)")).toEqual({
      op: "time",
      time_field: "calendar.date",
      transform: { kind: "shift", period: "year", offset: -1 },
      of: {
        op: "in_context",
        modifiers: [{ op: "remove_filters", scope: "dataset", dataset: "product" }],
        of: ref("sales_amount"),
      },
    });
  });
});

describe("variables", () => {
  test("inlined when used in the same filter context", () => {
    expect(map("VAR a = [Sales Amount] VAR b = a * 2 RETURN b - a").ir).toEqual({
      op: "subtract",
      args: [
        { op: "multiply", args: [ref("sales_amount"), { op: "literal", value: 2 }] },
        ref("sales_amount"),
      ],
    });
  });

  test("opaque when used inside CALCULATE, where DAX would not re-evaluate it", () => {
    const { ir, reasons } = map(
      "VAR x = [Sales Amount] RETURN CALCULATE(x, SAMEPERIODLASTYEAR('Calendar'[Date]))",
    );
    expect(ir).toMatchObject({ op: "time", of: { op: "opaque" } });
    expect(reasons).toEqual(["variable x is used in a different filter context"]);
  });

  test("a variable holding a filter table can be used as a CALCULATE filter", () => {
    const { ir } = map(
      "VAR p = DATESINPERIOD('Calendar'[Date], MAX('Calendar'[Date]), -3, MONTH) RETURN CALCULATE([Sales Amount], p)",
    );
    expect(ir).toMatchObject({ op: "time", transform: { kind: "rolling", count: 3 } });
  });

  test("the 12-month average from the fixture stays opaque", () => {
    const { ir } = map(
      [
        "VAR v_selDate = MAX ( 'Calendar'[Date] )",
        "VAR v_period = DATESINPERIOD ( 'Calendar'[Date], v_selDate, -12, MONTH )",
        "VAR v_result = CALCULATE ( AVERAGEX ( VALUES ( 'Calendar'[Date] ), [Sales Amount] ), v_period )",
        "VAR v_firstDate = MINX ( v_period, 'Calendar'[Date] )",
        "VAR v_lastDateSales = MAX ( Sales[Order Date] )",
        "RETURN IF ( v_firstDate <= v_lastDateSales, v_result )",
      ].join("\n"),
    );
    expect(JSON.stringify(ir)).toContain('"op":"opaque"');
  });
});

describe("conditions and scalars", () => {
  test("IF, SWITCH(TRUE()), ISBLANK and DIVIDE", () => {
    expect(map("IF(NOT ISBLANK([Margin]), DIVIDE([Margin], [Sales Amount]))").ir).toEqual({
      op: "if",
      condition: { op: "not", arg: { op: "is_blank", arg: ref("margin") } },
      when_true: {
        op: "divide",
        numerator: ref("margin"),
        denominator: ref("sales_amount"),
        on_zero: "null",
      },
    });
    expect(map("SWITCH(TRUE(), [Margin] > 0, 1, [Margin] < 0, -1, 0)").ir).toEqual({
      op: "if",
      condition: {
        op: "compare_values",
        left: ref("margin"),
        cmp: "gt",
        right: { op: "literal", value: 0 },
      },
      when_true: { op: "literal", value: 1 },
      when_false: {
        op: "if",
        condition: {
          op: "compare_values",
          left: ref("margin"),
          cmp: "lt",
          right: { op: "literal", value: 0 },
        },
        when_true: { op: "negate", arg: { op: "literal", value: 1 } },
        when_false: { op: "literal", value: 0 },
      },
    });
  });

  test("DIVIDE with an alternate result and unknown functions are opaque", () => {
    expect(map("DIVIDE([Margin], [Sales Amount], 0)").reasons).toEqual([
      "DIVIDE with an alternate result",
    ]);
    expect(map("RANKX(ALL(Product), [Margin])").reasons).toEqual([
      "DAX function RANKX is not mapped",
    ]);
  });

  test("RLS filters in row context, with the current user", () => {
    const parsed = parseDax(
      "'Store'[Store Code] = USERPRINCIPALNAME() && NOT Store[Store Code] IN {\"9\"}",
    );
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(new DaxToIr(salesScope(), { rowTable: "Store" }).rowPredicate(parsed.value)).toEqual({
      op: "and",
      args: [
        {
          op: "compare",
          field: "store.store_code",
          cmp: "eq",
          value: { op: "current_user", attribute: "email" },
        },
        {
          op: "not",
          arg: { op: "in", field: "store.store_code", values: [{ op: "literal", value: "9" }] },
        },
      ],
    });
  });

  test("calculated columns map at row level", () => {
    const parsed = parseDax("[Quantity] * RELATED(Product[ProductKey]) + 1");
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(new DaxToIr(salesScope(), { rowTable: "Sales" }).row(parsed.value)).toEqual({
      op: "add",
      args: [
        {
          op: "multiply",
          args: [
            { op: "field", field: "sales.quantity" },
            { op: "field", field: "product.product_key" },
          ],
        },
        { op: "literal", value: 1 },
      ],
    });
  });
});

test("slugs line up with the model's naming", () => {
  expect(slugify("# Customers (with Sales)")).toBe("count_customers_with_sales");
});
