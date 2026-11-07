<a id="people"></a>

# Entity: People (`people`)

One row per customer account.

- Domain: [Sample Database](../../domains/sample.md)
- Binding: h2 `PUBLIC.PEOPLE` (bound)
- Primary key: id
- Join: [customer_lifetime_value](customer_lifetime_value.md).user_id → [people](people.md).id (many-to-one)
- Join: [orders](orders.md).user_id → [people](people.md).id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `name` | string |  | name |
| `city` | string |  | city |
| `state` | string |  | state; values: AK, AL, AR, AZ, CA, CO, CT, DE, FL, GA, HI, IA, ID, IL, IN, KS, KY, LA, MA, MD |
| `source` | string | The channel the customer signed up through. | source; values: Affiliate, Facebook, Google, Organic, Twitter |
| `created_at` | datetime |  | creation timestamp |
