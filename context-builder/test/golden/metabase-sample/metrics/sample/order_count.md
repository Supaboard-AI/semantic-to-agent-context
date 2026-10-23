<a id="order_count"></a>

# Metric: Order count (`order_count`)

Number of rows in Orders.

- Domain: [Sample Database](../../domains/sample.md) · defined on [Orders](../../entities/sample/orders.md)
- Type: integer
- Usage: 230 views
- Examples: [Orders by customer source](../../examples/sample/orders_by_customer_source.md)

## IR

```json
{"op":"aggregate","agg":"count_rows","dataset":"orders"}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate).

## Source query (compiled by Metabase, h2)

```sql
SELECT COUNT(*) AS "count"
FROM "PUBLIC"."ORDERS"
```

## Original expression (mbql)

```json
{"aggregation":[["count"]],"source-table":2}
```
