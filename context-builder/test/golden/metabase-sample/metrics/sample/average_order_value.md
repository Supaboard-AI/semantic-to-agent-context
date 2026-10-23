<a id="average_order_value"></a>

# Metric: Average order value (`average_order_value`)

(Sum of Total in Orders) divided by (Number of rows in Orders).

- Domain: [Sample Database](../../domains/sample.md) · defined on [Orders](../../entities/sample/orders.md)
- Type: decimal · currency
- Usage: 95 views

## IR

```json
{"op":"divide","denominator":{"op":"aggregate","agg":"count_rows","dataset":"orders"},"numerator":{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"}},"on_zero":"null"}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field), [`divide`](../../ir-spec.md#divide).

Field bindings:
- `orders.total` → h2 `PUBLIC.ORDERS.TOTAL` (bound)

## Source query (compiled by Metabase, h2)

```sql
SELECT SUM("PUBLIC"."ORDERS"."TOTAL") / NULLIF(COUNT(*), 0) AS "aov"
FROM "PUBLIC"."ORDERS"
```

## Original expression (mbql)

```json
{"aggregation":[["aggregation-options",["/",["sum",["field",13,null]],["count"]],{"display-name":"Average order value","name":"aov"}]],"source-table":2}
```
