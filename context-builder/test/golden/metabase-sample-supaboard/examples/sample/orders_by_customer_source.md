<a id="orders_by_customer_source"></a>

# Example: Orders by customer source

- Domain: [Sample Database](../../domains/sample.md)
- Uses: [Order count](../../metrics/sample/order_count.md) by [people.source](../../entities/sample/people.md)

## Query (compiled by Metabase, h2)

```sql
SELECT "PUBLIC"."PEOPLE"."SOURCE", COUNT(*) AS "count"
FROM "PUBLIC"."ORDERS"
LEFT JOIN "PUBLIC"."PEOPLE" ON "PUBLIC"."ORDERS"."USER_ID" = "PUBLIC"."PEOPLE"."ID"
GROUP BY "PUBLIC"."PEOPLE"."SOURCE"
ORDER BY "PUBLIC"."PEOPLE"."SOURCE"
```
