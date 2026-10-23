<a id="widget_revenue"></a>

# Metric: Widget revenue (`widget_revenue`)

Sum of Total in Orders, counting only rows where Category (Products) = "Widget".

- Domain: [Sample Database](../../domains/sample.md) · defined on [Orders](../../entities/sample/orders.md)
- Type: decimal · currency
- Usage: 18 views

## IR

```json
{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"},"filter":{"op":"compare","cmp":"eq","field":"products.category","value":{"op":"literal","value":"Widget"}}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field), [`literal`](../../ir-spec.md#literal), [Comparisons: `compare`, `in`, `between`, `is_null`, `text`](../../ir-spec.md#comparisons).

Field bindings:
- `orders.total` → h2 `PUBLIC.ORDERS.TOTAL` (bound)
- `products.category` → h2 `PUBLIC.PRODUCTS.CATEGORY` (bound)

## Source query (compiled by Metabase, h2)

```sql
SELECT SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"
FROM "PUBLIC"."ORDERS"
LEFT JOIN "PUBLIC"."PRODUCTS" ON "PUBLIC"."ORDERS"."PRODUCT_ID" = "PUBLIC"."PRODUCTS"."ID"
WHERE "PUBLIC"."PRODUCTS"."CATEGORY" = 'Widget'
```

## Original expression (mbql)

```json
{"aggregation":[["sum",["field",13,null]]],"filter":["=",["field",29,{"source-field":11}],"Widget"],"source-table":2}
```
