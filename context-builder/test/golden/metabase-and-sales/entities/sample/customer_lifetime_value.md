<a id="customer_lifetime_value"></a>

# Entity: Customer lifetime value (`customer_lifetime_value`)

Total spend per customer.

- Domain: [Sample Database](../../domains/sample.md)
- Binding: defined by the query below, on Sample Database
- Join: [customer_lifetime_value](customer_lifetime_value.md).user_id → [people](people.md).id (many-to-one)
- Status: certified

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `user_id` | integer |  | → people.id |
| `lifetime_value` | decimal | Sum of the customer's order totals. | currency |

## Defined by query (written in Metabase, h2)

```sql
SELECT "USER_ID", SUM("TOTAL") AS "LIFETIME_VALUE"
FROM "PUBLIC"."ORDERS"
GROUP BY "USER_ID"
```
