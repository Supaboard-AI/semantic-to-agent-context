/**
 * A hand-built canonical model of Metabase's Sample Database (H2, schema `PUBLIC`): what the
 * Metabase driver (docs/task-manager.md item 6) should produce, trimmed to the shapes outputs need
 * to test. Tables, columns and semantic types follow the sample database; descriptions, metric
 * cards, the segment, the SQL model and the saved questions are our own, written the way a
 * Metabase admin would. The driver's test (platforms/metabase) replays
 * fixtures/metabase/sample-database and must produce exactly this model, so it follows the
 * driver's conventions (docs/plans/platforms.md §9): IDs from names, objects sorted by name,
 * `<kind>:<id>` origin keys, and no synonyms or instructions (Metabase OSS has neither).
 */
import type { Binding, NativeQuery, SemanticModel } from "../model.ts";
import { column, dataset, ir, metric, model } from "./builders.ts";

const DB = "sample_database";

const at = (table: string, col?: string): Binding =>
  col === undefined
    ? { status: "bound", datasource: DB, schema: "PUBLIC", table }
    : { status: "bound", datasource: DB, schema: "PUBLIC", table, column: col };

const mbql = (expression: string) => [{ dialect: "mbql" as const, expression }];

const compiled = (text: string): NativeQuery => ({
  language: "sql",
  dialect: "h2",
  text,
  origin: "bi_compiled",
});

export function metabaseSampleModel(): SemanticModel {
  return model("sample", "metabase", {
    name: "Sample Database",
    description: "Sample Company's orders, products, customers and reviews.",
    datasources: [
      {
        id: DB,
        name: "Sample Database",
        kind: "h2",
        mode: "direct",
        origin: { key: "database:1" },
      },
    ],
    datasets: [
      dataset(
        "orders",
        "Orders",
        [
          column("id", "ID", "integer", {
            semantic_type: "type/PK",
            binding: at("ORDERS", "ID"),
            origin: { key: "field:9" },
          }),
          column("user_id", "User ID", "integer", {
            semantic_type: "type/FK",
            binding: at("ORDERS", "USER_ID"),
            origin: { key: "field:10" },
          }),
          column("product_id", "Product ID", "integer", {
            semantic_type: "type/FK",
            binding: at("ORDERS", "PRODUCT_ID"),
            origin: { key: "field:11" },
          }),
          column("subtotal", "Subtotal", "decimal", {
            description: "Price before tax and discounts.",
            semantic_type: "type/Currency",
            binding: at("ORDERS", "SUBTOTAL"),
            origin: { key: "field:12" },
          }),
          column("tax", "Tax", "decimal", {
            semantic_type: "type/Currency",
            binding: at("ORDERS", "TAX"),
            origin: { key: "field:14" },
          }),
          column("total", "Total", "decimal", {
            description: "Amount billed, including tax.",
            semantic_type: "type/Currency",
            binding: at("ORDERS", "TOTAL"),
            origin: { key: "field:13" },
          }),
          column("discount", "Discount", "decimal", {
            semantic_type: "type/Discount",
            binding: at("ORDERS", "DISCOUNT"),
            origin: { key: "field:15" },
          }),
          column("created_at", "Created At", "datetime", {
            description: "When the order was placed.",
            semantic_type: "type/CreationTimestamp",
            dimension: { is_time: true },
            binding: at("ORDERS", "CREATED_AT"),
            origin: { key: "field:16" },
          }),
          column("quantity", "Quantity", "integer", {
            semantic_type: "type/Quantity",
            binding: at("ORDERS", "QUANTITY"),
            origin: { key: "field:17" },
          }),
        ],
        {
          description: "One row per order.",
          role: "fact",
          primary_key: ["id"],
          binding: at("ORDERS"),
          origin: { key: "table:2" },
        },
      ),
      dataset(
        "people",
        "People",
        [
          column("id", "ID", "integer", {
            semantic_type: "type/PK",
            binding: at("PEOPLE", "ID"),
            origin: { key: "field:40" },
          }),
          column("name", "Name", "string", {
            semantic_type: "type/Name",
            binding: at("PEOPLE", "NAME"),
            origin: { key: "field:41" },
          }),
          column("city", "City", "string", {
            semantic_type: "type/City",
            binding: at("PEOPLE", "CITY"),
            origin: { key: "field:42" },
          }),
          column("state", "State", "string", {
            semantic_type: "type/State",
            binding: at("PEOPLE", "STATE"),
            origin: { key: "field:43" },
            sample_values: [
              "AK",
              "AL",
              "AR",
              "AZ",
              "CA",
              "CO",
              "CT",
              "DE",
              "FL",
              "GA",
              "HI",
              "IA",
              "ID",
              "IL",
              "IN",
              "KS",
              "KY",
              "LA",
              "MA",
              "MD",
            ],
          }),
          column("source", "Source", "string", {
            description: "The channel the customer signed up through.",
            semantic_type: "type/Source",
            binding: at("PEOPLE", "SOURCE"),
            origin: { key: "field:44" },
            sample_values: ["Affiliate", "Facebook", "Google", "Organic", "Twitter"],
          }),
          column("created_at", "Created At", "datetime", {
            semantic_type: "type/CreationTimestamp",
            dimension: { is_time: true },
            binding: at("PEOPLE", "CREATED_AT"),
            origin: { key: "field:45" },
          }),
        ],
        {
          description: "One row per customer account.",
          role: "dimension",
          primary_key: ["id"],
          binding: at("PEOPLE"),
          origin: { key: "table:3" },
        },
      ),
      dataset(
        "products",
        "Products",
        [
          column("id", "ID", "integer", {
            semantic_type: "type/PK",
            binding: at("PRODUCTS", "ID"),
            origin: { key: "field:25" },
          }),
          column("ean", "Ean", "string", {
            hidden: true,
            binding: at("PRODUCTS", "EAN"),
            origin: { key: "field:26" },
          }),
          column("title", "Title", "string", {
            semantic_type: "type/Title",
            binding: at("PRODUCTS", "TITLE"),
            origin: { key: "field:27" },
          }),
          column("category", "Category", "string", {
            description: "One of Doohickey, Gadget, Gizmo or Widget.",
            semantic_type: "type/Category",
            binding: at("PRODUCTS", "CATEGORY"),
            origin: { key: "field:29" },
            sample_values: ["Doohickey", "Gadget", "Gizmo", "Widget"],
          }),
          column("vendor", "Vendor", "string", {
            semantic_type: "type/Company",
            binding: at("PRODUCTS", "VENDOR"),
            origin: { key: "field:28" },
          }),
          column("price", "Price", "decimal", {
            semantic_type: "type/Currency",
            binding: at("PRODUCTS", "PRICE"),
            origin: { key: "field:30" },
          }),
          column("rating", "Rating", "decimal", {
            semantic_type: "type/Score",
            binding: at("PRODUCTS", "RATING"),
            origin: { key: "field:31" },
          }),
        ],
        {
          description: "One row per product in the catalog.",
          role: "dimension",
          primary_key: ["id"],
          binding: at("PRODUCTS"),
          origin: { key: "table:4" },
        },
      ),
      dataset(
        "reviews",
        "Reviews",
        [
          column("id", "ID", "integer", {
            semantic_type: "type/PK",
            binding: at("REVIEWS", "ID"),
            origin: { key: "field:50" },
          }),
          column("product_id", "Product ID", "integer", {
            semantic_type: "type/FK",
            binding: at("REVIEWS", "PRODUCT_ID"),
            origin: { key: "field:51" },
          }),
          column("rating", "Rating", "integer", {
            semantic_type: "type/Score",
            binding: at("REVIEWS", "RATING"),
            origin: { key: "field:52" },
            sample_values: ["1", "2", "3", "4", "5"],
          }),
          column("created_at", "Created At", "datetime", {
            semantic_type: "type/CreationTimestamp",
            dimension: { is_time: true },
            binding: at("REVIEWS", "CREATED_AT"),
            origin: { key: "field:53" },
          }),
        ],
        {
          description: "One row per product review.",
          role: "unknown",
          primary_key: ["id"],
          binding: at("REVIEWS"),
          origin: { key: "table:8" },
        },
      ),
      // A Metabase model (card type "model") defined by native SQL.
      dataset(
        "customer_lifetime_value",
        "Customer lifetime value",
        [
          column("user_id", "User ID", "integer", {
            semantic_type: "type/FK",
            origin: { key: "column:USER_ID" },
          }),
          column("lifetime_value", "Lifetime value", "decimal", {
            description: "Sum of the customer's order totals.",
            semantic_type: "type/Currency",
            origin: { key: "column:LIFETIME_VALUE" },
          }),
        ],
        {
          description: "Total spend per customer.",
          binding: { status: "unbound", datasource: DB },
          native_query: {
            language: "sql",
            dialect: "h2",
            text: 'SELECT "USER_ID", SUM("TOTAL") AS "LIFETIME_VALUE"\nFROM "PUBLIC"."ORDERS"\nGROUP BY "USER_ID"',
            origin: "source",
          },
          certification: { status: "certified" },
          origin: { key: "card:31" },
        },
      ),
    ],
    relationships: [
      fk("customer_lifetime_value_user_id", "customer_lifetime_value", "user_id", "people"),
      fk("orders_product_id", "orders", "product_id", "products"),
      fk("orders_user_id", "orders", "user_id", "people"),
      fk("reviews_product_id", "reviews", "product_id", "products"),
    ],
    metrics: [
      metric(
        "average_order_value",
        "Average order value",
        ir.divide(ir.sum("orders", ir.field("orders.total")), ir.countRows("orders")),
        {
          dataset: "orders",
          datatype: "decimal",
          format: "currency",
          native_query: compiled(
            'SELECT SUM("PUBLIC"."ORDERS"."TOTAL") / NULLIF(COUNT(*), 0) AS "aov"\nFROM "PUBLIC"."ORDERS"',
          ),
          expressions: mbql(
            '{"aggregation":[["aggregation-options",["/",["sum",["field",13,null]],["count"]],{"display-name":"Average order value","name":"aov"}]],"source-table":2}',
          ),
          usage: { views: 95 },
          origin: { key: "card:14" },
        },
      ),
      metric("order_count", "Order count", ir.countRows("orders"), {
        dataset: "orders",
        datatype: "integer",
        native_query: compiled('SELECT COUNT(*) AS "count"\nFROM "PUBLIC"."ORDERS"'),
        expressions: mbql('{"aggregation":[["count"]],"source-table":2}'),
        usage: { views: 230 },
        origin: { key: "card:13" },
      }),
      // A native SQL metric: Metabase stores no structured definition, so the IR is opaque.
      metric(
        "repeat_customer_rate",
        "Repeat customer rate",
        ir.opaque("native SQL metric; Metabase stores no structured definition"),
        {
          description: "Share of customers with more than one order.",
          datatype: "decimal",
          format: "percent",
          native_query: {
            language: "sql",
            dialect: "h2",
            text: 'SELECT CAST(COUNT(CASE WHEN n > 1 THEN 1 END) AS DOUBLE) / COUNT(*) AS "rate"\nFROM (SELECT "USER_ID", COUNT(*) AS n FROM "PUBLIC"."ORDERS" GROUP BY "USER_ID")',
            origin: "source",
          },
          expressions: [
            {
              dialect: "sql",
              expression:
                'SELECT CAST(COUNT(CASE WHEN n > 1 THEN 1 END) AS DOUBLE) / COUNT(*) AS "rate"\nFROM (SELECT "USER_ID", COUNT(*) AS n FROM "PUBLIC"."ORDERS" GROUP BY "USER_ID")',
            },
          ],
          usage: { views: 40 },
          origin: { key: "card:16" },
        },
      ),
      metric("revenue", "Revenue", ir.sum("orders", ir.field("orders.total")), {
        description: "Total billed amount of all orders, including tax.",
        dataset: "orders",
        datatype: "decimal",
        format: "currency",
        native_query: compiled(
          'SELECT SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"\nFROM "PUBLIC"."ORDERS"',
        ),
        expressions: mbql('{"aggregation":[["sum",["field",13,null]]],"source-table":2}'),
        usage: { views: 412 },
        certification: { status: "certified" },
        origin: { key: "card:12" },
      }),
      metric(
        "widget_revenue",
        "Widget revenue",
        {
          op: "aggregate",
          agg: "sum",
          dataset: "orders",
          expr: ir.field("orders.total"),
          filter: ir.eq("products.category", "Widget"),
        },
        {
          dataset: "orders",
          datatype: "decimal",
          format: "currency",
          native_query: compiled(
            'SELECT SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"\nFROM "PUBLIC"."ORDERS"\nLEFT JOIN "PUBLIC"."PRODUCTS" ON "PUBLIC"."ORDERS"."PRODUCT_ID" = "PUBLIC"."PRODUCTS"."ID"\nWHERE "PUBLIC"."PRODUCTS"."CATEGORY" = \'Widget\'',
          ),
          expressions: mbql(
            '{"aggregation":[["sum",["field",13,null]]],"filter":["=",["field",29,{"source-field":11}],"Widget"],"source-table":2}',
          ),
          usage: { views: 18 },
          origin: { key: "card:15" },
        },
      ),
    ],
    named_filters: [
      {
        id: "large_orders",
        name: "Large orders",
        description: "Orders over $100.",
        dataset: "orders",
        predicate: {
          op: "compare",
          field: "orders.total",
          cmp: "gt",
          value: { op: "literal", value: 100 },
        },
        expressions: mbql('[">",["field",13,null],100]'),
        origin: { key: "segment:1" },
      },
    ],
    verified_queries: [
      {
        id: "orders_by_customer_source",
        question: "Orders by customer source",
        metrics: ["order_count"],
        dimensions: ["people.source"],
        native_query: compiled(
          'SELECT "PUBLIC"."PEOPLE"."SOURCE", COUNT(*) AS "count"\nFROM "PUBLIC"."ORDERS"\nLEFT JOIN "PUBLIC"."PEOPLE" ON "PUBLIC"."ORDERS"."USER_ID" = "PUBLIC"."PEOPLE"."ID"\nGROUP BY "PUBLIC"."PEOPLE"."SOURCE"\nORDER BY "PUBLIC"."PEOPLE"."SOURCE"',
        ),
        source: "metabase_question",
        origin: { key: "card:22" },
      },
      {
        id: "revenue_by_product_category",
        question: "Revenue by product category",
        metrics: ["revenue"],
        dimensions: ["products.category"],
        native_query: compiled(
          'SELECT "PUBLIC"."PRODUCTS"."CATEGORY", SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"\nFROM "PUBLIC"."ORDERS"\nLEFT JOIN "PUBLIC"."PRODUCTS" ON "PUBLIC"."ORDERS"."PRODUCT_ID" = "PUBLIC"."PRODUCTS"."ID"\nGROUP BY "PUBLIC"."PRODUCTS"."CATEGORY"\nORDER BY "PUBLIC"."PRODUCTS"."CATEGORY"',
        ),
        source: "metabase_question",
        origin: { key: "card:21" },
      },
    ],
  });
}

function fk(id: string, from: string, fromColumn: string, to: string) {
  return {
    id,
    from,
    to,
    from_columns: [fromColumn],
    to_columns: ["id"],
    cardinality: "many_to_one" as const,
    active: true,
  };
}
