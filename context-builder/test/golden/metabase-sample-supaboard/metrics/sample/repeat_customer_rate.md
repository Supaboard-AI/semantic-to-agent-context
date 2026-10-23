<a id="repeat_customer_rate"></a>

# Metric: Repeat customer rate (`repeat_customer_rate`)

Share of customers with more than one order.

- Domain: [Sample Database](../../domains/sample.md)
- Type: decimal · percent
- Usage: 40 views

## IR

No IR ([opaque](../../ir-spec.md#opaque)): native SQL metric; Metabase stores no structured definition. Reuse the source query if there is one, else the original expression, else say this metric can't be answered reliably. Never guess the missing logic.

## Source query (written in Metabase, h2)

```sql
SELECT CAST(COUNT(CASE WHEN n > 1 THEN 1 END) AS DOUBLE) / COUNT(*) AS "rate"
FROM (SELECT "USER_ID", COUNT(*) AS n FROM "PUBLIC"."ORDERS" GROUP BY "USER_ID")
```
