import { expect, test } from "bun:test";
import { metricFlowType } from "./metricflow.ts";
import { salesModel } from "./testing/index.ts";

test("maps each Sales metric to a MetricFlow type, or null", () => {
  const types = Object.fromEntries(salesModel().metrics.map((m) => [m.id, metricFlowType(m.ir)]));
  expect(types).toEqual({
    sales_qty: "simple",
    sales_amount: "simple",
    margin: "simple",
    margin_pct: "ratio",
    count_customers: "simple",
    // DAX DISTINCTCOUNT also counts BLANK: a distinct count plus a conditional one.
    count_customers_with_sales: "derived",
    sales_amount_ly: "derived",
    sales_amount_ytd: "cumulative",
    sales_amount_ytd_ly: "derived",
    sales_amount_delta_ly: "derived",
    sales_amount_pct_delta_ly: "derived",
    // AVERAGEX over dates, REMOVEFILTERS and USERELATIONSHIP have no MetricFlow equivalent
    sales_amount_avg_per_day: null,
    margin_pct_overall: null,
    sales_qty_by_delivery_date: null,
    red_sales: "derived",
    sales_amount_12m_average: null,
  });
});
