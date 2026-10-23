import { describe, expect, test } from "bun:test";
import { ir, metric, salesModel } from "../testing/index.ts";
import { dedupe, timeVariantLabel } from "./dedupe.ts";

describe("dedupe", () => {
  test("links time-intelligence variants to their base metric", () => {
    const m = dedupe(salesModel());
    const base = m.metrics.find((x) => x.id === "sales_amount");
    expect(base?.variants).toEqual([
      { kind: "delta_ly", metric: "sales_amount_delta_ly" },
      { kind: "ly", metric: "sales_amount_ly" },
      { kind: "pct_delta_ly", metric: "sales_amount_pct_delta_ly" },
      { kind: "ytd", metric: "sales_amount_ytd" },
      { kind: "ytd_ly", metric: "sales_amount_ytd_ly" },
    ]);
    const variantOf = Object.fromEntries(
      m.metrics.filter((x) => x.variant_of !== undefined).map((x) => [x.id, x.variant_of]),
    );
    expect(variantOf).toEqual({
      sales_amount_ly: "sales_amount",
      sales_amount_ytd: "sales_amount",
      sales_amount_ytd_ly: "sales_amount",
      sales_amount_delta_ly: "sales_amount",
      sales_amount_pct_delta_ly: "sales_amount",
    });
  });

  test("leaves other shapes alone: ratios, filters, iterators, a minus b of unrelated metrics", () => {
    const m = salesModel();
    m.metrics.push(
      metric(
        "qty_minus_amount",
        "Qty - Amount",
        ir.subtract(ir.ref("sales_qty"), ir.ref("sales_amount")),
      ),
    );
    const out = dedupe(m);
    for (const id of ["margin_pct", "red_sales", "sales_amount_avg_per_day", "qty_minus_amount"]) {
      const x = out.metrics.find((y) => y.id === id);
      expect(x?.variant_of).toBeUndefined();
      expect(x?.variants).toEqual([]);
    }
  });

  test("is pure and idempotent", () => {
    const input = salesModel();
    const before = structuredClone(input);
    const once = dedupe(input);
    expect(input).toEqual(before);
    expect(dedupe(once)).toEqual(once);
  });

  test("survives a reference cycle (validation reports it)", () => {
    const m = salesModel();
    m.metrics.push(
      metric(
        "a",
        "A",
        ir.time("calendar.date", { kind: "shift", period: "year", offset: -1 }, ir.ref("b")),
      ),
      metric(
        "b",
        "B",
        ir.time("calendar.date", { kind: "shift", period: "year", offset: -1 }, ir.ref("a")),
      ),
    );
    expect(() => dedupe(m)).not.toThrow();
  });
});

test.each([
  [{ kind: "to_date", period: "year" }, "ytd"],
  [{ kind: "to_date", period: "year", year_end: "06-30" }, "fytd"],
  [{ kind: "to_date", period: "month" }, "mtd"],
  [{ kind: "shift", period: "year", offset: -1 }, "ly"],
  [{ kind: "shift", period: "month", offset: -1 }, "lm"],
  [{ kind: "shift", period: "quarter", offset: 1 }, "nq"],
  [{ kind: "shift", period: "year", offset: -2 }, "2y_ago"],
  [{ kind: "parallel_period", period: "year", offset: -1 }, "py"],
  [{ kind: "parallel_period", period: "month", offset: -3 }, "3m_ago_full"],
  [{ kind: "rolling", period: "month", count: 12 }, "rolling_12m"],
] as const)("timeVariantLabel(%j) = %p", (transform, label) => {
  expect(timeVariantLabel(transform)).toBe(label);
});
