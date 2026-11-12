/**
 * A hand-built canonical model of `fixtures/power-bi/sales-pbip`: what the Power BI driver should
 * eventually produce, trimmed to the shapes core needs to test (simple, ratio, time intelligence,
 * filter-context, iterator, opaque and calculation-group metrics; RLS; one report page).
 * The DAX strings are copied from the fixture.
 */
import type { SemanticModel } from "../model.ts";
import { column, dataset, ir, metric, model } from "./builders.ts";

const dax = (expression: string) => [{ dialect: "dax" as const, expression }];
const sql = { status: "bound" as const, datasource: "dw", schema: "dbo" };

export function salesModel(): SemanticModel {
  return model("sales", "power-bi", {
    name: "Sales",
    datasources: [
      { id: "dw", name: "Contoso DW", kind: "sqlserver", database: "contoso", mode: "import" },
    ],
    datasets: [
      dataset(
        "sales",
        "Sales",
        [
          column("quantity", "Quantity", "integer", {
            binding: { ...sql, table: "sales", column: "quantity" },
          }),
          column("net_price", "Net Price", "decimal", {
            binding: { ...sql, table: "sales", column: "net_price" },
          }),
          column("unit_cost", "Unit Cost", "decimal", {
            binding: { ...sql, table: "sales", column: "unit_cost" },
          }),
          column("customer_key", "CustomerKey", "integer", { hidden: true }),
          column("product_key", "ProductKey", "integer", { hidden: true }),
          column("store_key", "StoreKey", "integer", { hidden: true }),
          column("order_date", "Order Date", "date", { dimension: { is_time: true } }),
          column("delivery_date", "Delivery Date", "date", { dimension: { is_time: true } }),
        ],
        { role: "fact", binding: { ...sql, table: "sales" } },
      ),
      dataset(
        "customer",
        "Customer",
        [
          column("customer_key", "CustomerKey", "integer"),
          column("customer", "Customer", "string"),
        ],
        { role: "dimension", primary_key: ["customer_key"] },
      ),
      dataset(
        "product",
        "Product",
        [
          column("product_key", "ProductKey", "integer"),
          column("product", "Product", "string"),
          column("color", "Color", "string"),
          column("brand", "Brand", "string"),
        ],
        { role: "dimension", primary_key: ["product_key"] },
      ),
      dataset(
        "store",
        "Store",
        [column("store_key", "StoreKey", "integer"), column("store_code", "Store Code", "string")],
        { role: "dimension", primary_key: ["store_key"] },
      ),
      dataset(
        "calendar",
        "Calendar",
        [
          column("date", "Date", "date", { dimension: { is_time: true, time_grain: "day" } }),
          column("year", "Year", "integer"),
          column("month_year", "Month (Year)", "string"),
        ],
        {
          role: "date",
          primary_key: ["date"],
          hierarchies: [
            {
              id: "calendar_hierarchy",
              name: "Calendar Hierarchy",
              levels: [
                { name: "Year", field: "year" },
                { name: "Month", field: "month_year" },
                { name: "Date", field: "date" },
              ],
              hidden: false,
            },
          ],
        },
      ),
      dataset("time_intelligence", "Time Intelligence", [column("show_as", "Show as", "string")], {
        role: "calculation_group",
        binding: { status: "bi_only" },
      }),
    ],
    relationships: [
      rel("sales_customer", "customer_key", "customer", "customer_key"),
      rel("sales_product", "product_key", "product", "product_key"),
      rel("sales_store", "store_key", "store", "store_key"),
      rel("sales_order_date", "order_date", "calendar", "date"),
      { ...rel("sales_delivery_date", "delivery_date", "calendar", "date"), active: false },
    ],
    metrics: [
      metric("sales_qty", "Sales Qty", ir.sum("sales", ir.field("sales.quantity")), {
        dataset: "sales",
        expressions: dax("sum('Sales'[Quantity])"),
        format: "#,##0",
      }),
      metric(
        "sales_amount",
        "Sales Amount",
        ir.sum("sales", {
          op: "multiply",
          args: [ir.field("sales.quantity"), ir.field("sales.net_price")],
        }),
        {
          dataset: "sales",
          expressions: dax("SUMX('Sales', 'Sales'[Quantity] * 'Sales'[Net Price])"),
          usage: { views: 120 },
          certification: { status: "certified" },
        },
      ),
      metric(
        "margin",
        "Margin",
        ir.sum("sales", {
          op: "multiply",
          args: [
            ir.field("sales.quantity"),
            { op: "subtract", args: [ir.field("sales.net_price"), ir.field("sales.unit_cost")] },
          ],
        }),
        {
          dataset: "sales",
          expressions: dax(
            "SUMX ( Sales, Sales[Quantity] * ( Sales[Net Price] - Sales[Unit Cost] ) )",
          ),
        },
      ),
      metric("margin_pct", "Margin %", ir.divide(ir.ref("margin"), ir.ref("sales_amount")), {
        dataset: "sales",
        expressions: dax("DIVIDE ( [Margin], [Sales Amount] )"),
        null_semantics: "dax_blank",
      }),
      metric("count_customers", "# Customers", ir.countRows("customer"), {
        dataset: "customer",
        expressions: dax("COUNTROWS('Customer')"),
      }),
      metric(
        "count_customers_with_sales",
        "# Customers (with Sales)",
        ir.distinctCountWithBlank("sales", "sales.customer_key"),
        { dataset: "sales", expressions: dax("DISTINCTCOUNT('Sales'[CustomerKey])") },
      ),
      metric(
        "sales_amount_ly",
        "Sales Amount (LY)",
        ir.time(
          "calendar.date",
          { kind: "shift", period: "year", offset: -1 },
          ir.ref("sales_amount"),
        ),
        {
          dataset: "sales",
          description: "Sales Amount Last Year considering a full month",
          expressions: dax("CALCULATE([Sales Amount], SAMEPERIODLASTYEAR('Calendar'[Date]))"),
        },
      ),
      metric(
        "sales_amount_ytd",
        "Sales Amount (YTD)",
        ir.time("calendar.date", { kind: "to_date", period: "year" }, ir.ref("sales_amount")),
        { dataset: "sales", expressions: dax("TOTALYTD([Sales Amount],'Calendar'[Date])") },
      ),
      metric(
        "sales_amount_ytd_ly",
        "Sales Amount (YTD, LY)",
        ir.time(
          "calendar.date",
          { kind: "shift", period: "year", offset: -1 },
          ir.ref("sales_amount_ytd"),
        ),
        {
          dataset: "sales",
          expressions: dax("CALCULATE([Sales Amount (YTD)], SAMEPERIODLASTYEAR('Calendar'[Date]))"),
        },
      ),
      metric(
        "sales_amount_delta_ly",
        "Sales Amount  (Δ LY)",
        ir.subtract(ir.ref("sales_amount"), ir.ref("sales_amount_ly")),
        { dataset: "sales", expressions: dax("[Sales Amount] - [Sales Amount (LY)]") },
      ),
      metric(
        "sales_amount_pct_delta_ly",
        "Sales Amount  (% Δ LY)",
        ir.divide(
          ir.subtract(ir.ref("sales_amount"), ir.ref("sales_amount_ly")),
          ir.ref("sales_amount_ly"),
        ),
        {
          dataset: "sales",
          expressions: dax(
            "var ly =[Sales Amount (LY)]\nreturn\nDIVIDE(\n        [Sales Amount]- ly,\n        ly\n    )",
          ),
          null_semantics: "dax_blank",
        },
      ),
      metric(
        "sales_amount_avg_per_day",
        "Sales Amount Avg per Day",
        { op: "iterate", over: ["calendar.date"], agg: "avg", of: ir.ref("sales_amount") },
        {
          dataset: "sales",
          expressions: dax("AVERAGEX(VALUES('Calendar'[Date]), [Sales Amount])"),
        },
      ),
      metric(
        "margin_pct_overall",
        "Margin % Overall",
        {
          op: "function",
          name: "round",
          args: [
            {
              op: "in_context",
              modifiers: [{ op: "remove_filters", scope: "all" }],
              of: ir.ref("margin_pct"),
            },
            { op: "literal", value: 2 },
          ],
        },
        {
          dataset: "sales",
          expressions: dax("ROUND ( CALCULATE( [Margin %], REMOVEFILTERS () ), 2 )"),
        },
      ),
      metric(
        "sales_qty_by_delivery_date",
        "Sales Qty by Delivery Date",
        {
          op: "in_context",
          modifiers: [{ op: "use_relationship", from: "sales.delivery_date", to: "calendar.date" }],
          of: ir.ref("sales_qty"),
        },
        {
          dataset: "sales",
          expressions: dax(
            "CALCULATE([Sales Qty], USERELATIONSHIP('Sales'[Delivery Date],'Calendar'[Date]))",
          ),
        },
      ),
      metric(
        "red_sales",
        "Red Sales",
        {
          op: "in_context",
          modifiers: [
            { op: "set_filter", predicate: ir.eq("product.color", "Red"), mode: "replace" },
          ],
          of: ir.ref("sales_amount"),
        },
        {
          dataset: "sales",
          expressions: dax("CALCULATE([Sales Amount], 'Product'[Color] = \"Red\")"),
        },
      ),
      metric(
        "sales_amount_12m_average",
        "Sales Amount (12M average)",
        ir.opaque("AVERAGEX over DATESINPERIOD months is not mapped yet"),
        {
          dataset: "sales",
          expressions: dax(
            "VAR v_selDate = MAX ( 'Calendar'[Date] ) VAR v_period = DATESINPERIOD ( 'Calendar'[Date], v_selDate, -12, MONTH ) …",
          ),
          hidden: true,
        },
      ),
    ],
    named_filters: [
      {
        id: "large_orders",
        name: "Large orders",
        dataset: "sales",
        predicate: {
          op: "compare",
          field: "sales.quantity",
          cmp: "gte",
          value: { op: "literal", value: 10 },
        },
        expressions: [],
      },
    ],
    parameters: [
      {
        id: "metric_choice",
        name: "Metric",
        kind: "field",
        datatype: "string",
        allowed_values: [],
        choices: [{ metric: "sales_amount" }, { metric: "sales_amount_ly" }],
      },
    ],
    calculation_groups: [
      {
        id: "time_intelligence",
        name: "Time Intelligence",
        dataset: "time_intelligence",
        precedence: 1,
        items: [
          {
            id: "ytd",
            name: "YTD",
            expressions: dax("CALCULATE ( SELECTEDMEASURE (), DATESYTD ( 'Calendar'[Date] ) )"),
            ir: ir.time(
              "calendar.date",
              { kind: "to_date", period: "year" },
              { op: "selected_metric" },
            ),
          },
          {
            id: "py",
            name: "PY",
            expressions: dax(
              "CALCULATE ( SELECTEDMEASURE (), SAMEPERIODLASTYEAR ( 'Calendar'[Date] ) )",
            ),
            ir: ir.time(
              "calendar.date",
              { kind: "shift", period: "year", offset: -1 },
              { op: "selected_metric" },
            ),
          },
        ],
      },
    ],
    verified_queries: [
      {
        id: "sales_last_year",
        question: "What were sales last year?",
        metrics: ["sales_amount_ly"],
        dimensions: [],
        source: "test",
      },
    ],
    security: {
      roles: [
        {
          id: "stores_cluster_1",
          name: "Stores Cluster 1",
          model_permission: "read",
          row_filters: [
            {
              dataset: "store",
              predicate: {
                op: "in",
                field: "store.store_code",
                values: ["1", "2", "4"].map((value) => ({ op: "literal" as const, value })),
              },
              expressions: dax(`'Store'[Store Code] IN {"1","2","4"}`),
              dynamic: false,
            },
          ],
          object_permissions: [],
        },
      ],
    },
    presentation: {
      reports: [
        {
          id: "sales_report",
          name: "Sales Report",
          filters: [],
          pages: [
            {
              id: "overview",
              name: "Overview",
              ordinal: 0,
              filters: [],
              hidden: false,
              slicers: [{ id: "year", field: "calendar.year", mode: "multi" }],
              visuals: [
                {
                  id: "total_sales",
                  type: "card",
                  source_type: "card",
                  measures: [{ metric: "sales_amount" }],
                  dimensions: [],
                  filters: [],
                  sort: [],
                  layout: { x: 0, y: 0, width: 200, height: 100 },
                },
                {
                  id: "sales_by_brand",
                  type: "column",
                  source_type: "clusteredColumnChart",
                  measures: [{ metric: "sales_amount" }, { metric: "sales_amount_ly" }],
                  dimensions: ["product.brand"],
                  filters: [],
                  sort: [{ by: { metric: "sales_amount" }, direction: "desc" }],
                  top_n: { n: 10, by: { metric: "sales_amount" } },
                  layout: { x: 200, y: 0, width: 600, height: 300 },
                },
              ],
            },
          ],
        },
      ],
    },
  });
}

function rel(id: string, fromColumn: string, to: string, toColumn: string) {
  return {
    id,
    from: "sales",
    to,
    from_columns: [fromColumn],
    to_columns: [toColumn],
    cardinality: "many_to_one" as const,
    active: true,
    cross_filter: "single" as const,
  };
}
