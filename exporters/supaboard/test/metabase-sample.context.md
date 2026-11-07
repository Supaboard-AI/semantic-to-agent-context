# Business context: Sample Database

This one document is the full business context: metric definitions, tables, examples and the rules for turning a metric's IR into a query.
- Each section starts with an HTML comment naming the file it came from. A mention of a file name, such as `ir-spec.md` or `metrics/<source>/<metric>.md`, means the section with that name.
- Answer with a metric only as its section defines it. If a metric isn't here, say so; never invent one.

# Overview

<!-- file: INDEX.md -->

## Sample Database: agent context

> Semantic layer from Metabase source `sample`: 5 entities, 5 metrics.
> Each metric file has the metric's IR; ir-spec.md says how to turn IR into a query.

### How to use

- Find the metric below or in a domain file, open its file, and write the query from its IR and field bindings.
- If a metric isn't listed, say so. Don't invent one.
- If a metric has no complete IR, follow its file's instructions. Never guess its logic.

### Metrics

| Metric | Definition | Domain |
| --- | --- | --- |
| Revenue | Total billed amount of all orders, including tax. | Sample Database |
| Order count | Number of rows in Orders. | Sample Database |
| Average order value | (Sum of Total in Orders) divided by (Number of rows in Orders). | Sample Database |
| Repeat customer rate | Share of customers with more than one order. | Sample Database |
| Widget revenue | Sum of Total in Orders, counting only rows where Category (Products) = "Widget". | Sample Database |

### Domains

- Sample Database: customer_lifetime_value, orders, people, products, reviews; 5 metrics

# Domains

<!-- file: domains/sample.md -->

## Domain: Sample Database (`sample`)

Sample Company's orders, products, customers and reviews.

- Source: Metabase
- Data sources: Sample Database (h2, direct)

### Entities

| Entity | Description | Key |
| --- | --- | --- |
| Customer lifetime value `customer_lifetime_value` | Total spend per customer. |  |
| Orders `orders` | One row per order. | id |
| People `people` | One row per customer account. | id |
| Products `products` | One row per product in the catalog. | id |
| Reviews `reviews` | One row per product review. | id |

### Joins

- customer_lifetime_value.user_id → people.id (many-to-one)
- orders.product_id → products.id (many-to-one)
- orders.user_id → people.id (many-to-one)
- reviews.product_id → products.id (many-to-one)

### Metrics

| Metric | Definition | Variants |
| --- | --- | --- |
| Average order value `average_order_value` | (Sum of Total in Orders) divided by (Number of rows in Orders). |  |
| Order count `order_count` | Number of rows in Orders. |  |
| Repeat customer rate `repeat_customer_rate` | Share of customers with more than one order. |  |
| Revenue `revenue` | Total billed amount of all orders, including tax. |  |
| Widget revenue `widget_revenue` | Sum of Total in Orders, counting only rows where Category (Products) = "Widget". |  |

### Named filters

- `large_orders` on orders: Orders over $100.

### Examples

- Orders by customer source: Order count by people.source
- Revenue by product category: Revenue by products.category

# Metrics

<!-- file: metrics/sample/average_order_value.md -->

## Metric: Average order value (`average_order_value`)

(Sum of Total in Orders) divided by (Number of rows in Orders).

- Domain: Sample Database · defined on Orders
- Type: decimal · currency
- Usage: 95 views

### IR

```json
{"op":"divide","denominator":{"op":"aggregate","agg":"count_rows","dataset":"orders"},"numerator":{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"}},"on_zero":"null"}
```

Read with ir-spec.md: `aggregate`, `field`, `divide`.

Field bindings:
- `orders.total` → h2 `PUBLIC.ORDERS.TOTAL` (bound)

### Source query (compiled by Metabase, h2)

```sql
SELECT SUM("PUBLIC"."ORDERS"."TOTAL") / NULLIF(COUNT(*), 0) AS "aov"
FROM "PUBLIC"."ORDERS"
```

### Original expression (mbql)

```json
{"aggregation":[["aggregation-options",["/",["sum",["field",13,null]],["count"]],{"display-name":"Average order value","name":"aov"}]],"source-table":2}
```

<!-- file: metrics/sample/order_count.md -->

## Metric: Order count (`order_count`)

Number of rows in Orders.

- Domain: Sample Database · defined on Orders
- Type: integer
- Usage: 230 views
- Examples: Orders by customer source

### IR

```json
{"op":"aggregate","agg":"count_rows","dataset":"orders"}
```

Read with ir-spec.md: `aggregate`.

### Source query (compiled by Metabase, h2)

```sql
SELECT COUNT(*) AS "count"
FROM "PUBLIC"."ORDERS"
```

### Original expression (mbql)

```json
{"aggregation":[["count"]],"source-table":2}
```

<!-- file: metrics/sample/repeat_customer_rate.md -->

## Metric: Repeat customer rate (`repeat_customer_rate`)

Share of customers with more than one order.

- Domain: Sample Database
- Type: decimal · percent
- Usage: 40 views

### IR

No IR (opaque): native SQL metric; Metabase stores no structured definition. Reuse the source query if there is one, else the original expression, else say this metric can't be answered reliably. Never guess the missing logic.

### Source query (written in Metabase, h2)

```sql
SELECT CAST(COUNT(CASE WHEN n > 1 THEN 1 END) AS DOUBLE) / COUNT(*) AS "rate"
FROM (SELECT "USER_ID", COUNT(*) AS n FROM "PUBLIC"."ORDERS" GROUP BY "USER_ID")
```

<!-- file: metrics/sample/revenue.md -->

## Metric: Revenue (`revenue`)

Total billed amount of all orders, including tax.

- Domain: Sample Database · defined on Orders
- Type: decimal · currency
- Status: certified
- Usage: 412 views
- Examples: Revenue by product category

### IR

```json
{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"}}
```

Read with ir-spec.md: `aggregate`, `field`.

Field bindings:
- `orders.total` → h2 `PUBLIC.ORDERS.TOTAL` (bound)

### Source query (compiled by Metabase, h2)

```sql
SELECT SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"
FROM "PUBLIC"."ORDERS"
```

### Original expression (mbql)

```json
{"aggregation":[["sum",["field",13,null]]],"source-table":2}
```

<!-- file: metrics/sample/widget_revenue.md -->

## Metric: Widget revenue (`widget_revenue`)

Sum of Total in Orders, counting only rows where Category (Products) = "Widget".

- Domain: Sample Database · defined on Orders
- Type: decimal · currency
- Usage: 18 views

### IR

```json
{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"},"filter":{"op":"compare","cmp":"eq","field":"products.category","value":{"op":"literal","value":"Widget"}}}
```

Read with ir-spec.md: `aggregate`, `field`, `literal`, Comparisons: `compare`, `in`, `between`, `is_null`, `text`.

Field bindings:
- `orders.total` → h2 `PUBLIC.ORDERS.TOTAL` (bound)
- `products.category` → h2 `PUBLIC.PRODUCTS.CATEGORY` (bound)

### Source query (compiled by Metabase, h2)

```sql
SELECT SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"
FROM "PUBLIC"."ORDERS"
LEFT JOIN "PUBLIC"."PRODUCTS" ON "PUBLIC"."ORDERS"."PRODUCT_ID" = "PUBLIC"."PRODUCTS"."ID"
WHERE "PUBLIC"."PRODUCTS"."CATEGORY" = 'Widget'
```

### Original expression (mbql)

```json
{"aggregation":[["sum",["field",13,null]]],"filter":["=",["field",29,{"source-field":11}],"Widget"],"source-table":2}
```

# Tables

<!-- file: entities/sample/customer_lifetime_value.md -->

## Entity: Customer lifetime value (`customer_lifetime_value`)

Total spend per customer.

- Domain: Sample Database
- Binding: defined by the query below, on Sample Database
- Join: customer_lifetime_value.user_id → people.id (many-to-one)
- Status: certified

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `user_id` | integer |  | → people.id |
| `lifetime_value` | decimal | Sum of the customer's order totals. | currency |

### Defined by query (written in Metabase, h2)

```sql
SELECT "USER_ID", SUM("TOTAL") AS "LIFETIME_VALUE"
FROM "PUBLIC"."ORDERS"
GROUP BY "USER_ID"
```

<!-- file: entities/sample/orders.md -->

## Entity: Orders (`orders`)

One row per order.

- Domain: Sample Database
- Binding: h2 `PUBLIC.ORDERS` (bound)
- Primary key: id
- Join: orders.product_id → products.id (many-to-one)
- Join: orders.user_id → people.id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `user_id` | integer |  | → people.id |
| `product_id` | integer |  | → products.id |
| `subtotal` | decimal | Price before tax and discounts. | currency |
| `tax` | decimal |  | currency |
| `total` | decimal | Amount billed, including tax. | currency |
| `discount` | decimal |  | discount |
| `created_at` | datetime | When the order was placed. | creation timestamp |
| `quantity` | integer |  | quantity |

### Named filters

- `large_orders` Large orders: Orders over $100.
  ```json
  {"op":"compare","cmp":"gt","field":"orders.total","value":{"op":"literal","value":100}}
  ```

<!-- file: entities/sample/people.md -->

## Entity: People (`people`)

One row per customer account.

- Domain: Sample Database
- Binding: h2 `PUBLIC.PEOPLE` (bound)
- Primary key: id
- Join: customer_lifetime_value.user_id → people.id (many-to-one)
- Join: orders.user_id → people.id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `name` | string |  | name |
| `city` | string |  | city |
| `state` | string |  | state; values: AK, AL, AR, AZ, CA, CO, CT, DE, FL, GA, HI, IA, ID, IL, IN, KS, KY, LA, MA, MD |
| `source` | string | The channel the customer signed up through. | source; values: Affiliate, Facebook, Google, Organic, Twitter |
| `created_at` | datetime |  | creation timestamp |

<!-- file: entities/sample/products.md -->

## Entity: Products (`products`)

One row per product in the catalog.

- Domain: Sample Database
- Binding: h2 `PUBLIC.PRODUCTS` (bound)
- Primary key: id
- Join: orders.product_id → products.id (many-to-one)
- Join: reviews.product_id → products.id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `title` | string |  | title |
| `category` | string | One of Doohickey, Gadget, Gizmo or Widget. | category; values: Doohickey, Gadget, Gizmo, Widget |
| `vendor` | string |  | company |
| `price` | decimal |  | currency |
| `rating` | decimal |  | score |

<!-- file: entities/sample/reviews.md -->

## Entity: Reviews (`reviews`)

One row per product review.

- Domain: Sample Database
- Binding: h2 `PUBLIC.REVIEWS` (bound)
- Primary key: id
- Join: reviews.product_id → products.id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `product_id` | integer |  | → products.id |
| `rating` | integer |  | score; values: 1, 2, 3, 4, 5 |
| `created_at` | datetime |  | creation timestamp |

# Worked examples

<!-- file: examples/sample/orders_by_customer_source.md -->

## Example: Orders by customer source

- Domain: Sample Database
- Uses: Order count by people.source

### Query (compiled by Metabase, h2)

```sql
SELECT "PUBLIC"."PEOPLE"."SOURCE", COUNT(*) AS "count"
FROM "PUBLIC"."ORDERS"
LEFT JOIN "PUBLIC"."PEOPLE" ON "PUBLIC"."ORDERS"."USER_ID" = "PUBLIC"."PEOPLE"."ID"
GROUP BY "PUBLIC"."PEOPLE"."SOURCE"
ORDER BY "PUBLIC"."PEOPLE"."SOURCE"
```

<!-- file: examples/sample/revenue_by_product_category.md -->

## Example: Revenue by product category

- Domain: Sample Database
- Uses: Revenue by products.category

### Query (compiled by Metabase, h2)

```sql
SELECT "PUBLIC"."PRODUCTS"."CATEGORY", SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"
FROM "PUBLIC"."ORDERS"
LEFT JOIN "PUBLIC"."PRODUCTS" ON "PUBLIC"."ORDERS"."PRODUCT_ID" = "PUBLIC"."PRODUCTS"."ID"
GROUP BY "PUBLIC"."PRODUCTS"."CATEGORY"
ORDER BY "PUBLIC"."PRODUCTS"."CATEGORY"
```

# How to read the metric IR

<!-- file: ir-spec.md -->

## IR spec

Version 2.0 (metric IR version 2). This file defines the metric IR: what each construct means, and how to translate it to SQL or MongoDB. It covers only the constructs this context uses.

### Contents

- How to read the IR
- Fields, bindings and joins
- Null semantics (`null_semantics`)
- `aggregate`
- `field`
- `literal`
- `divide`
- Comparisons: `compare`, `in`, `between`, `is_null`, `text`
- `opaque`

### How to read the IR

Each metric has an `ir`: a tree of nodes, each with an `op`. It says **what** the metric computes. You write the query for your own target (any SQL dialect, MongoDB, the BI tool itself). Nothing in the IR is a query string.

**The context.** A question defines a *context*:
- the **grouping**: the fields the answer is broken down by, e.g. "by year and brand";
- the **filters**: e.g. "for 2024", "in Europe".

A metric is evaluated **once per cell**: one result row per combination of grouping values, under all the filters. A field you group by also counts as a filter for that row. When the "Brand = Contoso" row is computed, `Brand = Contoso` is part of its context. Some constructs below remove or replace filters, and this rule says what they act on.

**Two levels.**
- *Metric-level* nodes produce one value per cell: `aggregate`, `metric`, `divide`, `in_context`, `time`, ….
- *Row-level* nodes produce one value per row of a dataset, and appear only inside `aggregate.expr`, filters and calculated fields: `field`, `literal`, arithmetic, `function`, `if`.

**Before writing a query:**
1. If the metric has a `native_query`, it is the source's own query. Prefer reusing it, or use it to check your result.
2. Resolve every field through its binding (next section).
3. If any part of the IR is `opaque`, follow the `opaque` rules. Never invent the missing logic.
4. **Aggregate first, then combine.** Compute each operand per cell in its own subquery or pipeline, then join the results on the grouping fields. Never join two fact tables before aggregating: the rows multiply and the sums come out wrong.

The examples below use a Sales model:
- `sales`: quantity, net_price, unit_cost, order_date, delivery_date;
- `product`: color, brand;
- `calendar`: date, year, month_year;
- `store`: store_code.

`sales` joins `product`, `store` and `calendar` (on `order_date`) many-to-one.

### Fields, bindings and joins

- **Field references** are `"<dataset>.<field>"`, e.g. `"sales.net_price"`. They are logical names.
- A field's **binding** gives its physical location:
  - `table`/`column`, plus `datasource`, `database` and `schema`, for relational sources;
  - `path` (a list of keys) for nested documents.
- **Binding status:**
  - `bound`: the location is known. Use it.
  - `inferred`: likely right but unconfirmed. Use it, and mention the assumption if the result looks wrong.
  - `unbound`: the location is unknown. Don't guess a table. Say the field can't be located.
  - `bi_only`: the data exists only inside the BI tool (calculated tables, Power Query steps, Import-mode copies). Query the BI tool if you can, or say it can't be answered from the source.
- **Joins** follow the model's `relationships`. Each one links `from_columns` on the many side to `to_columns` on the one side.
  - Filters on the one side restrict the many side: filtering `product.color` keeps only matching `sales` rows. Use inner joins for that.
  - Only `active` relationships apply, unless a metric says `use_relationship`.
  - In MongoDB, a relationship is a `$lookup` from the many-side collection, or a field already embedded in the document.

### Null semantics (`null_semantics`)

Every metric says how empty values behave.

- **`sql`:** standard SQL. `NULL` propagates through arithmetic. Aggregates skip `NULL`. An aggregate over no rows is `NULL`, except a count, which is `0`.
- **`dax_blank`:** the metric comes from DAX, where an empty value is BLANK.
  - **Arithmetic:** BLANK acts as `0` in `+` and `−` (`BLANK + 5 = 5`; `BLANK + BLANK = BLANK`). It stays BLANK in `×` and `÷` (`BLANK × 5 = BLANK`).
  - **Comparisons:** BLANK equals `0` and `""`, so `x = 0` is true when `x` is BLANK.
  - **No rows:** any aggregate over no rows, counts included, is BLANK. A cell where every metric is BLANK is usually not shown at all.
  - **Text:** text comparisons are **case-insensitive** (`"red" = "Red"`).

  SQL translation:
  - wrap operands of `+`/`−` in `COALESCE(x, 0)`, but keep `NULL` when both are `NULL`;
  - leave `×`/`÷` as they are;
  - turn a `COUNT` of `0` into `NULL` if you want to match the BI tool exactly;
  - compare text with `LOWER()` or a case-insensitive collation.

  MongoDB: use `$ifNull: [x, 0]` the same way.

### `aggregate`

Takes the rows of `dataset` that survive the context, keeps those that match `filter` (if any), evaluates the row-level `expr` per row, and aggregates the results with `agg`. Filters on related datasets reach `dataset` through relationships. `count_rows` counts rows and has no `expr`.

```json
{"op":"aggregate","agg":"sum","dataset":"sales","expr":{"op":"multiply","args":[{"op":"field","field":"sales.quantity"},{"op":"field","field":"sales.net_price"}]},"filter":{"op":"compare","field":"product.color","cmp":"eq","value":{"op":"literal","value":"Red"}}}
```
Reads as: the sum of quantity × net price over sales rows whose product is red.

SQL:
```sql
SELECT <grouping>, SUM(CASE WHEN p.color = 'Red' THEN s.quantity * s.net_price END) AS value
FROM sales s JOIN product p ON s.product_key = p.product_key
WHERE <the question's filters>
GROUP BY <grouping>
-- If no other metric shares this query, the filter can go in WHERE instead of CASE.
-- Some dialects support SUM(...) FILTER (WHERE ...).
```
MongoDB:
```js
[{ $lookup: { from: "product", localField: "product_key", foreignField: "product_key", as: "p" } },
 { $unwind: "$p" },
 { $match: { /* the question's filters */ } },
 { $group: { _id: { /* grouping */ },
             value: { $sum: { $cond: [{ $eq: ["$p.color", "Red"] }, { $multiply: ["$quantity", "$net_price"] }, 0] } } } }]
```

| Aggregation | Meaning | SQL | MongoDB | Note |
|---|---|---|---|---|
| `sum` | Total | `SUM(x)` | `$sum` |  |
| `count_rows` | Number of rows (no `expr`) | `COUNT(*)` | `$sum: 1` | Under `dax_blank`, no rows gives empty, not 0 |

### `field`

The value of one field in the current row: a column in SQL, or a document path in MongoDB (`"$net_price"`, or `"$address.city"` for a nested path). Resolve it through the field's binding. When the field belongs to a related dataset, join along the relationship first. It is a row-level node.

```json
{"op":"field","field":"sales.net_price"}
```

### `literal`

A constant: a string, number, boolean or `null`.
- `datatype: "date"` marks a `YYYY-MM-DD` string. Use `DATE '2024-01-31'` in SQL and `ISODate("2024-01-31")` in MongoDB.
- `datatype: "datetime"` marks an ISO 8601 timestamp.

```json
{"op":"compare","field":"calendar.date","cmp":"gte","value":{"op":"literal","value":"2024-01-01","datatype":"date"}}
```

### `divide`

`numerator / denominator`. Both sides are evaluated per cell, or per row at row level, before dividing.
- **`on_zero: "null"`:** a zero or empty denominator gives an empty result (DAX `DIVIDE`).
- **`on_zero: "error"`:** it is an error, as with a plain `/`. Treat it as empty, and say the source would show an error.

```json
{"op":"divide","numerator":{"op":"metric","metric":"margin"},"denominator":{"op":"metric","metric":"sales_amount"},"on_zero":"null"}
```

SQL: `num.value / NULLIF(den.value, 0)`. Cast to a decimal type first if both operands are integers (some dialects truncate integer division).
MongoDB: `{ $cond: [{ $in: ["$den", [0, null]] }, null, { $divide: ["$num", "$den"] }] }`

### Comparisons: `compare`, `in`, `between`, `is_null`, `text`

Row-level tests on one field, used in filters, `if` conditions and security rules.
- **`compare`:** `cmp` is one of `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, against `value`.
- **`in`:** the field equals any of `values`.
- **`between`:** `low ≤ field ≤ high`, inclusive.
- **`is_null`:** the field is empty.
- **`text`:** `match` is `contains`, `starts_with` or `ends_with`, honouring `case_sensitive`.

Under `null_semantics: dax_blank`, text equality ignores case (see null semantics).

```json
{"op":"in","field":"store.store_code","values":[{"op":"literal","value":"1"},{"op":"literal","value":"2"}]}
```

| IR | SQL | MongoDB `$match` |
|---|---|---|
| `compare` eq/ne/lt/lte/gt/gte | `=`, `<>`, `<`, `<=`, `>`, `>=` | `$eq`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte` |
| `in` | `IN (...)` | `$in` |
| `between` | `BETWEEN low AND high` | `{ $gte: low, $lte: high }` |
| `is_null` | `IS NULL` | `{ field: null }` (also matches a missing field) |
| `text` contains | `LIKE '%v%'` (`ILIKE`, or `LOWER()` on both sides when not `case_sensitive`) | `$regex` with the value escaped; option `i` when not `case_sensitive` |

### `opaque`

The source expression couldn't be translated. `reason` says why, and the original is in the metric's `expressions`. When only part of a tree is opaque, the metric's IR is *partial*. **The same rules apply to the whole metric:**

1. **Never invent the missing logic,** and never approximate it silently.
2. If the metric has a `native_query`, use it.
3. Else, if you can query the BI tool itself (e.g. DAX against Power BI), run the original expression there.
4. Else, tell the user this metric can't be computed reliably from the source data. Show its definition and its original expression.
5. If you offer an approximation, label it as one and say what it leaves out.

```json
{"op":"opaque","reason":"AVERAGEX over DATESINPERIOD months is not mapped yet"}
```
