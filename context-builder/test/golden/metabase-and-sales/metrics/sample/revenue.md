<a id="revenue"></a>

# Metric: Revenue (`revenue`)

Total billed amount of all orders, including tax.

- Domain: [Sample Database](../../domains/sample.md) · defined on [Orders](../../entities/sample/orders.md)
- Type: decimal · currency
- Status: certified
- Usage: 412 views
- Examples: [Revenue by product category](../../examples/sample/revenue_by_product_category.md)

## IR

```json
{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field).

Field bindings:
- `orders.total` → h2 `PUBLIC.ORDERS.TOTAL` (bound)

## Source query (compiled by Metabase, h2)

```sql
SELECT SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"
FROM "PUBLIC"."ORDERS"
```

## Original expression (mbql)

```json
{"aggregation":[["sum",["field",13,null]]],"source-table":2}
```
