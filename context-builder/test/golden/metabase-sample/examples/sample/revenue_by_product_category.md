<a id="revenue_by_product_category"></a>

# Example: Revenue by product category

- Domain: [Sample Database](../../domains/sample.md)
- Uses: [Revenue](../../metrics/sample/revenue.md) by [products.category](../../entities/sample/products.md)

## Query (compiled by Metabase, h2)

```sql
SELECT "PUBLIC"."PRODUCTS"."CATEGORY", SUM("PUBLIC"."ORDERS"."TOTAL") AS "sum"
FROM "PUBLIC"."ORDERS"
LEFT JOIN "PUBLIC"."PRODUCTS" ON "PUBLIC"."ORDERS"."PRODUCT_ID" = "PUBLIC"."PRODUCTS"."ID"
GROUP BY "PUBLIC"."PRODUCTS"."CATEGORY"
ORDER BY "PUBLIC"."PRODUCTS"."CATEGORY"
```
