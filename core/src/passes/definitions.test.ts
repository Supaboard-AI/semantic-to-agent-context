import { describe, expect, test } from "bun:test";
import type { MetricExpr } from "../ir.ts";
import {
  model as emptyModel,
  ir,
  metabaseSampleModel,
  metric,
  salesModel,
} from "../testing/index.ts";
import {
  definitions,
  describeMetricExpr,
  describePredicate,
  Names,
  relativePeriod,
} from "./definitions.ts";

describe("definitions", () => {
  test("renders a sentence per metric; the author's description wins", () => {
    const out = definitions(salesModel());
    expect(Object.fromEntries(out.metrics.map((m) => [m.id, m.definition_en]))).toEqual({
      sales_qty: "Sum of Quantity in Sales.",
      sales_amount: "Sum of Quantity × Net Price in Sales.",
      margin: "Sum of Quantity × (Net Price − Unit Cost) in Sales.",
      margin_pct: '"Margin" divided by "Sales Amount".',
      count_customers: "Number of rows in Customer.",
      count_customers_with_sales:
        "(Number of distinct CustomerKey values in Sales) plus (if (Number of rows in Sales, counting only rows where CustomerKey is empty) > 0 then 1, otherwise 0).",
      sales_amount_ly: "Sales Amount Last Year considering a full month",
      sales_amount_ytd: '"Sales Amount" year to date (by Date (Calendar)).',
      sales_amount_ytd_ly:
        '"Sales Amount (YTD)" for the same period one year earlier (by Date (Calendar)).',
      sales_amount_delta_ly: '"Sales Amount" minus "Sales Amount (LY)".',
      sales_amount_pct_delta_ly:
        '("Sales Amount" minus "Sales Amount (LY)") divided by "Sales Amount (LY)".',
      sales_amount_avg_per_day: '"Sales Amount" computed per Date (Calendar), then averaged.',
      margin_pct_overall: '("Margin %" ignoring all filters) rounded to 2 decimals.',
      sales_qty_by_delivery_date:
        '"Sales Qty" using the relationship Delivery Date (Sales) → Date (Calendar).',
      red_sales: '"Sales Amount" where Color (Product) = "Red".',
      sales_amount_12m_average:
        "Defined by a DAX expression that could not be translated; see the original expression.",
    });
    expect(out.metrics.find((m) => m.id === "sales_amount_ly")?.definition_source).toBe("author");
    expect(out.metrics.find((m) => m.id === "sales_qty")?.definition_source).toBe("template");
  });

  const one = (ir: MetricExpr) => {
    const m = salesModel();
    m.metrics.push(
      metric("probe", "Probe", ir, { expressions: [{ dialect: "tableau", expression: "…" }] }),
    );
    return definitions(m).metrics.at(-1)?.definition_en;
  };

  test("filters, predicates and partial IR", () => {
    expect(
      one({
        op: "aggregate",
        agg: "sum",
        dataset: "sales",
        expr: ir.field("sales.quantity"),
        filter: {
          op: "and",
          args: [
            { op: "in", field: "product.color", values: [ir.lit("Red"), ir.lit("Blue")] },
            {
              op: "or",
              args: [
                { op: "is_null", field: "sales.unit_cost" },
                { op: "not", arg: ir.eq("sales.quantity", 0) },
              ],
            },
          ],
        },
      }),
    ).toBe(
      'Sum of Quantity in Sales, counting only rows where Color (Product) is one of "Red", "Blue" and (Unit Cost is empty or not (Quantity = 0)).',
    );
    expect(one(ir.divide(ir.ref("margin"), ir.opaque("LOOKUPVALUE")))).toBe(
      '"Margin" divided by an untranslated part. Part of it could not be translated; see the original Tableau calculation expression.',
    );
  });

  test("time transforms, grains and iterators", () => {
    const t = (transform: object) =>
      one(ir.time("calendar.date", transform as never, ir.ref("sales_qty")));
    expect(t({ kind: "rolling", period: "month", count: 12 })).toBe(
      '"Sales Qty" over the trailing 12 months (by Date (Calendar)).',
    );
    expect(t({ kind: "parallel_period", period: "quarter", offset: -1 })).toBe(
      '"Sales Qty" for the whole previous quarter (by Date (Calendar)).',
    );
    expect(t({ kind: "shift", period: "month", offset: -3 })).toBe(
      '"Sales Qty" for the same period three months earlier (by Date (Calendar)).',
    );
    expect(t({ kind: "to_date", period: "year", year_end: "06-30" })).toBe(
      '"Sales Qty" fiscal year to date (year ends 06-30) (by Date (Calendar)).',
    );
    expect(
      one({
        op: "at_grain",
        mode: "fixed",
        fields: ["customer.customer_key"],
        of: ir.ref("sales_qty"),
      }),
    ).toBe('"Sales Qty" computed at the level of CustomerKey (Customer).');
    expect(one({ op: "at_grain", mode: "fixed", fields: [], of: ir.ref("sales_qty") })).toBe(
      '"Sales Qty" over all data.',
    );
    expect(
      one({
        op: "aggregate",
        agg: "percentile",
        p: 0.9,
        dataset: "sales",
        expr: ir.field("sales.net_price"),
      }),
    ).toBe("90th percentile of Net Price in Sales.");
  });

  test("conditions and context modifiers", () => {
    expect(
      one({
        op: "if",
        condition: { op: "compare_values", left: ir.ref("margin"), cmp: "gt", right: ir.lit(0) },
        when_true: ir.ref("margin"),
      }),
    ).toBe('If "Margin" > 0 then "Margin", otherwise empty.');
    expect(
      one({
        op: "in_context",
        modifiers: [
          {
            op: "remove_filters",
            scope: "dataset_except",
            dataset: "product",
            except: ["product.brand"],
            keep_visual_selection: true,
          },
          {
            op: "set_filter",
            predicate: {
              op: "text",
              field: "product.product",
              match: "starts_with",
              value: "Contoso",
              case_sensitive: false,
            },
            mode: "intersect",
          },
        ],
        of: ir.ref("sales_qty"),
      }),
    ).toBe(
      '"Sales Qty" ignoring filters on Product except Brand (Product) outside the user\'s selection, also restricted to Product (Product) starts with "Contoso".',
    );
  });

  test("in_context without modifiers renders just the inner metric", () => {
    expect(one({ op: "in_context", modifiers: [], of: ir.ref("sales_qty") })).toBe('"Sales Qty".');
  });

  test("is pure", () => {
    const input = salesModel();
    const before = structuredClone(input);
    definitions(input);
    expect(input).toEqual(before);
    expect(definitions(emptyModel("e", "metabase")).metrics).toEqual([]);
  });
});

test("relative periods read the way people say them", () => {
  expect(relativePeriod("day", -30, -1)).toBe("in the 30 days before today");
  expect(relativePeriod("day", -30, 0)).toBe("today or in the 30 days before it");
  expect(relativePeriod("day", -1, -1)).toBe("yesterday");
  expect(relativePeriod("month", 0, 0)).toBe("in the current month");
  expect(relativePeriod("quarter", -1, -1)).toBe("in the previous quarter");
  expect(relativePeriod("month", 1, 3)).toBe("in the 3 months after the current month");
  expect(relativePeriod("week", -4, -2)).toBe(
    "in the weeks -4 to -2 counted from the current week",
  );
  expect(relativePeriod("day", -30)).toBe("in or after the day 30 days before today");
  expect(relativePeriod("month", undefined, -1)).toBe(
    "in or before the month 1 month before the current month",
  );
  expect(relativePeriod("month", undefined, 0)).toBe("in or before the current month");
});

test("describe helpers read a chart's value and filter in English", () => {
  const names = new Names(metabaseSampleModel());
  expect(describeMetricExpr(ir.sum("orders", ir.field("orders.total")), names)).toBe(
    "Sum of Total in Orders",
  );
  expect(describePredicate(ir.eq("products.category", "Widget"), names)).toBe(
    'Category (Products) = "Widget"',
  );
});
