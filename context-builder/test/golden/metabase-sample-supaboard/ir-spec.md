# IR spec

Version 2.0 (metric IR version 2). This file defines the metric IR: what each construct means, and how to translate it to SQL or MongoDB. It covers only the constructs this context uses.

## Contents

- [How to read the IR](#reading)
- [Fields, bindings and joins](#fields)
- [Null semantics (`null_semantics`)](#null-semantics)
- [`aggregate`](#aggregate)
- [`field`](#field)
- [`literal`](#literal)
- [`divide`](#divide)
- [Comparisons: `compare`, `in`, `between`, `is_null`, `text`](#comparisons)
- [`opaque`](#opaque)

<a id="reading"></a>

## How to read the IR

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

<a id="fields"></a>

## Fields, bindings and joins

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

<a id="null-semantics"></a>

## Null semantics (`null_semantics`)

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

<a id="aggregate"></a>

## `aggregate`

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

<a id="field"></a>

## `field`

The value of one field in the current row: a column in SQL, or a document path in MongoDB (`"$net_price"`, or `"$address.city"` for a nested path). Resolve it through the field's binding. When the field belongs to a related dataset, join along the relationship first. It is a row-level node.

```json
{"op":"field","field":"sales.net_price"}
```

<a id="literal"></a>

## `literal`

A constant: a string, number, boolean or `null`.
- `datatype: "date"` marks a `YYYY-MM-DD` string. Use `DATE '2024-01-31'` in SQL and `ISODate("2024-01-31")` in MongoDB.
- `datatype: "datetime"` marks an ISO 8601 timestamp.

```json
{"op":"compare","field":"calendar.date","cmp":"gte","value":{"op":"literal","value":"2024-01-01","datatype":"date"}}
```

<a id="divide"></a>

## `divide`

`numerator / denominator`. Both sides are evaluated per cell, or per row at row level, before dividing.
- **`on_zero: "null"`:** a zero or empty denominator gives an empty result (DAX `DIVIDE`).
- **`on_zero: "error"`:** it is an error, as with a plain `/`. Treat it as empty, and say the source would show an error.

```json
{"op":"divide","numerator":{"op":"metric","metric":"margin"},"denominator":{"op":"metric","metric":"sales_amount"},"on_zero":"null"}
```

SQL: `num.value / NULLIF(den.value, 0)`. Cast to a decimal type first if both operands are integers (some dialects truncate integer division).
MongoDB: `{ $cond: [{ $in: ["$den", [0, null]] }, null, { $divide: ["$num", "$den"] }] }`

<a id="comparisons"></a>

## Comparisons: `compare`, `in`, `between`, `is_null`, `text`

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

<a id="opaque"></a>

## `opaque`

The source expression couldn't be translated. `reason` says why, and the original is in the metric's `expressions`. When only part of a tree is opaque, the metric's IR is *partial*. **The same rules apply to the whole metric:**

1. **Never invent the missing logic,** and never approximate it silently.
2. If the metric has a `native_query`, use it.
3. Else, if you can query the BI tool itself (e.g. DAX against Power BI), run the original expression there.
4. Else, tell the user this metric can't be computed reliably from the source data. Show its definition and its original expression.
5. If you offer an approximation, label it as one and say what it leaves out.

```json
{"op":"opaque","reason":"AVERAGEX over DATESINPERIOD months is not mapped yet"}
```
