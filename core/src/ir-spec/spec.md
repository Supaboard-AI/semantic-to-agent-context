<!--
  Source of ir-spec.md (see docs/plans/ir-spec.md). Each section starts with a marker line:
    <!-- section id="<anchor>" covers="<spec keys, space-separated, or 'always'>" -->
  `agg:*` and `fn:*` mean every aggregation / function. Examples are fenced as ```json ir:<level>
  (metric, row, predicate, modifier, calc-item) and must validate against the Sales test model.
  {{aggregations}} and {{functions}} are replaced by tables filtered to what a build uses.
  This comment is not rendered.
-->

<!-- section id="reading" covers="always" -->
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

<!-- section id="fields" covers="always" -->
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

<!-- section id="null-semantics" covers="null:sql null:dax_blank" -->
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

<!-- section id="aggregate" covers="op:aggregate agg:*" -->
## `aggregate`

Takes the rows of `dataset` that survive the context, keeps those that match `filter` (if any), evaluates the row-level `expr` per row, and aggregates the results with `agg`. Filters on related datasets reach `dataset` through relationships. `count_rows` counts rows and has no `expr`.

```json ir:metric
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

{{aggregations}}

<!-- section id="field" covers="op:field" -->
## `field`

The value of one field in the current row: a column in SQL, or a document path in MongoDB (`"$net_price"`, or `"$address.city"` for a nested path). Resolve it through the field's binding. When the field belongs to a related dataset, join along the relationship first. It is a row-level node.

```json ir:row
{"op":"field","field":"sales.net_price"}
```

<!-- section id="literal" covers="op:literal" -->
## `literal`

A constant: a string, number, boolean or `null`.
- `datatype: "date"` marks a `YYYY-MM-DD` string. Use `DATE '2024-01-31'` in SQL and `ISODate("2024-01-31")` in MongoDB.
- `datatype: "datetime"` marks an ISO 8601 timestamp.

```json ir:predicate
{"op":"compare","field":"calendar.date","cmp":"gte","value":{"op":"literal","value":"2024-01-01","datatype":"date"}}
```

<!-- section id="parameter" covers="op:parameter" -->
## `parameter`

The current value of one of the model's `parameters`: a what-if value, or a Tableau parameter.
- If the question sets it ("with a 10% discount"), use that value.
- Otherwise use the parameter's `default`, and say so in the answer.

Bind it as a query parameter or a literal.

```json ir:metric
{"op":"multiply","args":[{"op":"metric","metric":"sales_amount"},{"op":"parameter","parameter":"discount"}]}
```

<!-- section id="current-user" covers="op:current_user" -->
## `current_user`

The identity of the person asking, as `username`, `email` or a `custom` attribute (named in `name`). It appears only in row-level security filters.
- Take the value from your platform's authenticated session.
- Never guess it, and never take it from the question text.
- If you can't get it, apply no data and say why.

```json ir:predicate
{"op":"compare","field":"store.store_code","cmp":"eq","value":{"op":"current_user","attribute":"custom","name":"store_code"}}
```

<!-- section id="arithmetic" covers="op:add op:subtract op:multiply op:negate" -->
## `add`, `subtract`, `multiply`, `negate`

These apply arithmetic to their `args` in order: `subtract` of `[a, b, c]` is `a − b − c`. They work at both levels.
- **Row level** (inside `aggregate.expr`): plain column arithmetic per row.
- **Metric level:** compute each operand per cell first, then combine. Use separate subqueries joined on the grouping when the operands come from different datasets.

Null handling follows the metric's `null_semantics`.

```json ir:metric
{"op":"subtract","args":[{"op":"metric","metric":"sales_amount"},{"op":"metric","metric":"sales_amount_ly"}]}
```

SQL: `a.value - b.value` after joining the two per-cell results on the grouping fields. MongoDB: `$add`, `$subtract`, `$multiply`; `negate` is `$multiply: [-1, x]`.

<!-- section id="divide" covers="op:divide" -->
## `divide`

`numerator / denominator`. Both sides are evaluated per cell, or per row at row level, before dividing.
- **`on_zero: "null"`:** a zero or empty denominator gives an empty result (DAX `DIVIDE`).
- **`on_zero: "error"`:** it is an error, as with a plain `/`. Treat it as empty, and say the source would show an error.

```json ir:metric
{"op":"divide","numerator":{"op":"metric","metric":"margin"},"denominator":{"op":"metric","metric":"sales_amount"},"on_zero":"null"}
```

SQL: `num.value / NULLIF(den.value, 0)`. Cast to a decimal type first if both operands are integers (some dialects truncate integer division).
MongoDB: `{ $cond: [{ $in: ["$den", [0, null]] }, null, { $divide: ["$num", "$den"] }] }`

<!-- section id="function" covers="op:function fn:*" -->
## `function`

A scalar function, applied to its `args` per cell (metric level) or per row (row level).

```json ir:metric
{"op":"function","name":"round","args":[{"op":"metric","metric":"margin_pct"},{"op":"literal","value":2}]}
```

{{functions}}

<!-- section id="if" covers="op:if" -->
## `if`

If `condition` holds, the value is `when_true`; otherwise it is `when_false`, or empty when `when_false` is omitted.
- **At metric level**, the condition compares per-cell values (see `compare_values`, `is_blank`).
- **At row level**, it tests the row's fields.

```json ir:metric
{"op":"if","condition":{"op":"compare_values","left":{"op":"metric","metric":"margin"},"cmp":"gt","right":{"op":"literal","value":0}},"when_true":{"op":"metric","metric":"margin"}}
```

SQL: `CASE WHEN m.margin > 0 THEN m.margin END`. MongoDB: `{ $cond: [{ $gt: ["$margin", 0] }, "$margin", null] }`

<!-- section id="metric" covers="op:metric" -->
## `metric`

The value of another metric, `metric` (its ID), in the **same** context. Read that metric's own IR and translate it the same way.
- In SQL, a common table expression per referenced metric, grouped by the same fields, keeps this readable.
- In MongoDB, use a separate accumulator in the same `$group`, or a separate pipeline merged on the group key.

```json ir:metric
{"op":"metric","metric":"sales_amount"}
```

<!-- section id="selected-metric" covers="op:selected_metric" -->
## `selected_metric`

This appears only in a calculation group item: a reusable modifier such as "YTD" or "Prior year" that applies to any metric. It stands for the metric the item is applied to.
- To answer "Sales Amount, YTD", substitute `{"op":"metric","metric":"sales_amount"}` for it, then translate the result.
- An item can apply to any metric unless the question says otherwise.

```json ir:calc-item
{"op":"time","time_field":"calendar.date","transform":{"kind":"to_date","period":"year"},"of":{"op":"selected_metric"}}
```

<!-- section id="in-context" covers="op:in_context" -->
## `in_context`

Evaluates `of` in a **changed** context. Each modifier in `modifiers` changes the cell's context in order (`remove_filters`, `set_filter`, `use_relationship`). The value is then joined back to the cell. This is DAX `CALCULATE`.

General pattern:
1. Compute `of` in its own subquery or pipeline, using the modified filters and grouping.
2. Join it to the main result on whichever grouping fields remain.
3. If no grouping fields remain, the value is the same on every row (a cross join).

SQL:
```sql
WITH main AS (SELECT year, brand, ... GROUP BY year, brand),
     changed AS (SELECT year, <of> AS value FROM ... WHERE <modified filters> GROUP BY year)
SELECT main.*, changed.value FROM main LEFT JOIN changed ON changed.year = main.year
```
MongoDB: compute both inside one `$facet`, or as two pipelines merged on the remaining group keys.

<!-- section id="remove-filters" covers="op:remove_filters" -->
## `remove_filters` (in `in_context`)

Removes filters from the context. A removed grouping field is no longer grouped by: the value repeats across its rows.
- **`scope: "all"`:** every filter and every grouping field goes. The value is the grand total.
- **`scope: "dataset"`:** removes filters and grouping on all fields of `dataset`, and on datasets it reaches through many-to-one relationships (its dimension tables).
- **`scope: "fields"`:** removes filters and grouping on `fields` only.
- **`scope: "dataset_except"`:** like `dataset`, but filters and grouping on the `except` fields stay.
- **`keep_visual_selection: true`:** the question's explicit filters still apply, but the grouping on the affected fields goes. This is "percent of the total of what is selected" (DAX `ALLSELECTED`).

```json ir:metric
{"op":"divide","numerator":{"op":"metric","metric":"sales_amount"},"denominator":{"op":"in_context","modifiers":[{"op":"remove_filters","scope":"fields","fields":["product.brand"]}],"of":{"op":"metric","metric":"sales_amount"}},"on_zero":"null"}
```
Reads as: the share of sales for each brand, out of all brands.

SQL: `SUM(x) / NULLIF(SUM(SUM(x)) OVER (PARTITION BY <grouping minus brand>), 0)`. If the question filters brand and you need the unfiltered total, use the subquery pattern from `in_context` instead.
MongoDB: `$setWindowFields` with `partitionBy` set to the remaining group keys, or a second `$group` without `brand`, merged back.

<!-- section id="set-filter" covers="op:set_filter" -->
## `set_filter` (in `in_context`)

Adds `predicate` to the context.
- **`mode: "replace"`** (DAX's default): first remove the question's filters **and grouping** on the predicate's fields, then apply the predicate. In a "by color" breakdown, every row shows the red value.
- **`mode: "intersect"`:** AND the predicate with the existing context. In the "Blue" row, a red-only metric is empty.

When the question neither filters nor groups by the predicate's fields, both modes mean the same thing: add the predicate. That is the usual case.

```json ir:metric
{"op":"in_context","modifiers":[{"op":"set_filter","predicate":{"op":"compare","field":"product.color","cmp":"eq","value":{"op":"literal","value":"Red"}},"mode":"replace"}],"of":{"op":"metric","metric":"sales_amount"}}
```

SQL (usual case): `SUM(CASE WHEN p.color = 'Red' THEN s.quantity * s.net_price END)`, or the condition in `WHERE`. For `replace` when the question touches `color`, use the `in_context` subquery pattern without the question's color filter and grouping.
MongoDB: `$cond` inside the accumulator, or a `$match` in a separate pipeline.

<!-- section id="use-relationship" covers="op:use_relationship" -->
## `use_relationship` (in `in_context`)

For this metric, join `from` to `to` instead of the active relationship between the same two datasets. The model's relationship list contains it as an inactive relationship. Example: count sales by **delivery** date instead of order date.

```json ir:metric
{"op":"in_context","modifiers":[{"op":"use_relationship","from":"sales.delivery_date","to":"calendar.date"}],"of":{"op":"metric","metric":"sales_qty"}}
```

SQL: in this metric's subquery, `JOIN calendar c ON s.delivery_date = c.date` instead of `ON s.order_date = c.date`. MongoDB: `$lookup` with `localField: "delivery_date"`.

<!-- section id="time" covers="op:time" -->
## `time`

Evaluates `of` over a different set of dates. `time_field` (usually the date table's date) defines **the dates in the context**: every date that passes the question's filters and the cell's grouping on date fields.
- For a cell "year = 2024", the dates in context are 2024-01-01 … 2024-12-31.
- With no date filter, they are every date in the date table.

`transform` maps that set of dates to a new one. `of` is then evaluated with the date filters replaced by the new set, and all other filters kept. Time transforms nest: the inner node sees the outer one's dates.

The usual implementation:
1. Compute `of` per date-grouping key (day, month, year) over the needed range.
2. Join the shifted or accumulated rows to each cell.

Window functions (SQL `OVER`, MongoDB `$setWindowFields`) are often the simplest way. Date arithmetic is dialect-specific:
- `DATEADD(year, -1, d)` in SQL Server and Snowflake;
- `d - INTERVAL '1 year'` in Postgres;
- `DATE_SUB` in BigQuery;
- `$dateAdd` in MongoDB 5.0+.

<!-- section id="time-to-date" covers="transform:to_date" -->
## `time` transform `to_date`

The dates from the start of the `period` that contains the context's last date, through that last date. This is YTD, QTD, MTD or WTD.
- In a "March 2024" cell, year-to-date covers 2024-01-01 … 2024-03-31.
- `year_end: "MM-DD"` sets a fiscal year that ends on that day. With `06-30`, the year starts on July 1.

```json ir:metric
{"op":"time","time_field":"calendar.date","transform":{"kind":"to_date","period":"year"},"of":{"op":"metric","metric":"sales_amount"}}
```

SQL: `WHERE d.date BETWEEN DATE_TRUNC('year', :last_date) AND :last_date`. Or, per month row, `SUM(month_value) OVER (PARTITION BY year ORDER BY month ROWS UNBOUNDED PRECEDING)`.
MongoDB: `$setWindowFields: { partitionBy: "$year", sortBy: { month: 1 }, output: { ytd: { $sum: "$value", window: { documents: ["unbounded", "current"] } } } }`.

<!-- section id="time-shift" covers="transform:shift" -->
## `time` transform `shift`

Every date in the context moves by `offset` periods. A negative offset goes back. "Same period last year" is `{"kind":"shift","period":"year","offset":-1}`.
- 2024-03-01 … 2024-03-31 becomes 2023-03-01 … 2023-03-31.
- Days that don't exist (Feb 29) map to the last day of that month.
- Only dates inside the date table's range count.

```json ir:metric
{"op":"time","time_field":"calendar.date","transform":{"kind":"shift","period":"year","offset":-1},"of":{"op":"metric","metric":"sales_amount"}}
```

SQL, grouped by year: compute `of` per year, then `LEFT JOIN prev ON prev.year = cur.year - 1`. Grouped by date range: `WHERE d.date BETWEEN DATEADD(year, -1, :start) AND DATEADD(year, -1, :end)`.
MongoDB: `$dateAdd: { startDate: "$date", unit: "year", amount: 1 }` on the source rows, so last year's values land on this year's key, then `$group` and merge.

<!-- section id="time-parallel-period" covers="transform:parallel_period" -->
## `time` transform `parallel_period`

The **whole** `period`(s) that contain the context's dates, moved by `offset`. In a "March 2024" cell, `{"kind":"parallel_period","period":"year","offset":-1}` covers all of 2023, not just March 2023. That is the difference from `shift`.

```json ir:metric
{"op":"time","time_field":"calendar.date","transform":{"kind":"parallel_period","period":"year","offset":-1},"of":{"op":"metric","metric":"sales_amount"}}
```

SQL: `WHERE d.date >= DATEADD(<period>, <offset>, DATE_TRUNC('<period>', :start)) AND d.date < DATEADD(<period>, <offset> + 1, DATE_TRUNC('<period>', :end))`. MongoDB: `$dateTrunc` the context's first and last dates to `period`, then `$dateAdd` them by `offset` (and `offset + 1` for the exclusive end).

<!-- section id="time-rolling" covers="transform:rolling" -->
## `time` transform `rolling`

The trailing `count` periods ending on the context's last date: after `last_date − count periods`, through `last_date`. "Last 12 months" in a "March 2024" cell covers 2023-04-01 … 2024-03-31.

```json ir:metric
{"op":"time","time_field":"calendar.date","transform":{"kind":"rolling","period":"month","count":12},"of":{"op":"metric","metric":"sales_amount"}}
```

SQL: `WHERE d.date > DATEADD(month, -12, :last_date) AND d.date <= :last_date`. Or, per month row, `SUM(value) OVER (ORDER BY month ROWS 11 PRECEDING)`; this needs a row for every month, including empty ones.
MongoDB: `$setWindowFields` with `window: { range: [-11, 0], unit: "month" }` sorted by date.

<!-- section id="iterate" covers="op:iterate" -->
## `iterate`

Evaluates `of` once per distinct combination of the `over` fields within the cell, then combines those values with `agg`. Empty values are skipped. "Average daily sales" is `of` = sales, `over` = date, `agg` = `avg`: the average over the days that had sales.

```json ir:metric
{"op":"iterate","over":["calendar.date"],"agg":"avg","of":{"op":"metric","metric":"sales_amount"}}
```

SQL:
```sql
SELECT <grouping>, AVG(v) FROM (
  SELECT <grouping>, c.date, SUM(s.quantity * s.net_price) AS v
  FROM sales s JOIN calendar c ON s.order_date = c.date
  WHERE <the question's filters> GROUP BY <grouping>, c.date) t
GROUP BY <grouping>
```
MongoDB: two `$group` stages. The first groups by the grouping plus the date and computes `of`. The second groups by the grouping alone and applies `$avg`.

<!-- section id="at-grain" covers="op:at_grain" -->
## `at_grain`

Evaluates `of` at a grain other than the question's. It changes the grouping only; filters are unchanged unless an enclosing `in_context` removes them.
- **`mode: "fixed"`:** group by exactly `fields` and ignore the question's grouping. An empty `fields` list means the grand total. Join the value to each row on the fixed fields it shares with the question.
- **`mode: "include"`:** group by the question's grouping **plus** `fields`. The result is finer than the cell, so an enclosing `iterate` or aggregate combines it back.
- **`mode: "exclude"`:** group by the question's grouping **minus** `fields`. The value repeats across the excluded field's rows. Unlike `remove_filters`, filters on the excluded fields still apply.

```json ir:metric
{"op":"at_grain","mode":"fixed","fields":["store.store_code"],"of":{"op":"metric","metric":"sales_amount"}}
```

SQL: a subquery `GROUP BY` the target grain, joined on the shared fields; or a window function partitioned by the target grain. MongoDB: a `$group` at the target grain, merged with `$lookup` or `$facet`.

<!-- section id="comparisons" covers="op:compare op:in op:between op:is_null op:text" -->
## Comparisons: `compare`, `in`, `between`, `is_null`, `text`

Row-level tests on one field, used in filters, `if` conditions and security rules.
- **`compare`:** `cmp` is one of `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, against `value`.
- **`in`:** the field equals any of `values`.
- **`between`:** `low ≤ field ≤ high`, inclusive.
- **`is_null`:** the field is empty.
- **`text`:** `match` is `contains`, `starts_with` or `ends_with`, honouring `case_sensitive`.

Under `null_semantics: dax_blank`, text equality ignores case (see null semantics).

```json ir:predicate
{"op":"in","field":"store.store_code","values":[{"op":"literal","value":"1"},{"op":"literal","value":"2"}]}
```

| IR | SQL | MongoDB `$match` |
|---|---|---|
| `compare` eq/ne/lt/lte/gt/gte | `=`, `<>`, `<`, `<=`, `>`, `>=` | `$eq`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte` |
| `in` | `IN (...)` | `$in` |
| `between` | `BETWEEN low AND high` | `{ $gte: low, $lte: high }` |
| `is_null` | `IS NULL` | `{ field: null }` (also matches a missing field) |
| `text` contains | `LIKE '%v%'` (`ILIKE`, or `LOWER()` on both sides when not `case_sensitive`) | `$regex` with the value escaped; option `i` when not `case_sensitive` |

<!-- section id="relative-period" covers="op:relative_period" -->
## `relative_period`

Keeps rows whose date or datetime `field` falls in whole `period`s `start` … `end`, both inclusive, counted from the **current period**: `0` is the period containing today, `-1` the one before, `1` the one after.
- It is relative to **when the query runs**. It ignores the question's filters and grouping, unlike the `time` transforms, which follow each cell's dates.
- "Today" is in the reporting time zone of the source tool. If you don't know it, say which time zone you assumed.
- Bounds are period starts: `field ≥ start of period start` and `field < start of period end + 1`. For a datetime field this keeps the whole of the last day.
- `start` or `end` may be missing, which leaves that side **open**: drop that half of the condition. At least one is set.
- Weeks start on the target's default first day (Postgres: Monday; MongoDB `$dateTrunc`: Sunday unless `startOfWeek` is set). If the user cares, ask.

```json ir:predicate
{"op":"relative_period","field":"calendar.date","period":"day","start":-30,"end":-1}
```
Reads as: the 30 days before today, without today.

```json ir:predicate
{"op":"relative_period","field":"calendar.date","period":"month","end":-1}
```
Reads as: any date before the current month (`end` only, so there is no lower bound).

| Phrase (e.g. Metabase) | `start` | `end` |
|---|---|---|
| last 30 days | `-30` | `-1` |
| last 30 days, including today | `-30` | `0` |
| this month | `0` | `0` |
| previous quarter | `-1` | `-1` |
| next 3 months | `1` | `3` |
| on or after 30 days ago (`>= relative-datetime -30 day`) | `-30` | – |
| before this month (`< relative-datetime 0 month`) | – | `-1` |

SQL (Postgres; use the dialect's `DATEADD`/`DATE_ADD` elsewhere):
```sql
WHERE d.date >= DATE_TRUNC('day', CURRENT_DATE) + INTERVAL '-30 day'
  AND d.date <  DATE_TRUNC('day', CURRENT_DATE) + INTERVAL '0 day'   -- end + 1 = 0
```
MongoDB (5.0+), with `$$NOW`:
```js
{ $match: { $expr: { $and: [
  { $gte: ["$date", { $dateAdd: { startDate: { $dateTrunc: { date: "$$NOW", unit: "day" } }, unit: "day", amount: -30 } }] },
  { $lt:  ["$date", { $dateTrunc: { date: "$$NOW", unit: "day" } }] } ] } } }
```

<!-- section id="logic" covers="op:and op:or op:not" -->
## Logic: `and`, `or`, `not`

These combine predicates. `and` and `or` take two or more `args`; `not` takes one `arg`.

```json ir:predicate
{"op":"or","args":[{"op":"is_null","field":"sales.unit_cost"},{"op":"not","arg":{"op":"compare","field":"sales.quantity","cmp":"eq","value":{"op":"literal","value":0}}}]}
```

SQL: `AND`, `OR`, `NOT (...)`. MongoDB: `$and`, `$or`, and `$nor: [p]` for `not`.

<!-- section id="value-conditions" covers="op:compare_values op:is_blank" -->
## Value conditions: `compare_values`, `is_blank`

These conditions compare **computed values** rather than one field with a constant. They appear in `if` and in filters.
- **`compare_values`:** compares `left` and `right` with `cmp`. Both sides are at the same level as where the condition appears: metric values per cell inside a metric-level `if`, row values inside a row-level one.
- **`is_blank`:** true when `arg` is empty. Under `dax_blank`, `0` is not blank here.

```json ir:metric
{"op":"if","condition":{"op":"is_blank","arg":{"op":"metric","metric":"sales_amount_ly"}},"when_true":{"op":"literal","value":0},"when_false":{"op":"metric","metric":"sales_amount_ly"}}
```

SQL: per-cell comparisons go in `CASE WHEN` over the per-cell results (or in `HAVING`); `is_blank` is `IS NULL`. MongoDB: `$cond` with `$gt`, … after the `$group`; `is_blank` is `{ $eq: [{ $ifNull: ["$x", null] }, null] }`.

<!-- section id="opaque" covers="op:opaque" -->
## `opaque`

The source expression couldn't be translated. `reason` says why, and the original is in the metric's `expressions`. When only part of a tree is opaque, the metric's IR is *partial*. **The same rules apply to the whole metric:**

1. **Never invent the missing logic,** and never approximate it silently.
2. If the metric has a `native_query`, use it.
3. Else, if you can query the BI tool itself (e.g. DAX against Power BI), run the original expression there.
4. Else, tell the user this metric can't be computed reliably from the source data. Show its definition and its original expression.
5. If you offer an approximation, label it as one and say what it leaves out.

```json ir:metric
{"op":"opaque","reason":"AVERAGEX over DATESINPERIOD months is not mapped yet"}
```
