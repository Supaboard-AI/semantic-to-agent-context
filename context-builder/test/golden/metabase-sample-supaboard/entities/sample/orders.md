<a id="orders"></a>

# Entity: Orders (`orders`)

One row per order.

- Domain: [Sample Database](../../domains/sample.md)
- Binding: h2 `PUBLIC.ORDERS` (bound)
- Primary key: id
- Join: [orders](orders.md).product_id → [products](products.md).id (many-to-one)
- Join: [orders](orders.md).user_id → [people](people.md).id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `user_id` | integer |  | → people.id |
| `product_id` | integer |  | → products.id |
| `subtotal` | decimal | Price before tax and discounts. | currency |
| `tax` | decimal |  | currency |
| `total` | decimal | Amount billed, including tax. | currency |
| `discount` | decimal |  | discount |
| `created_at` | datetime | When the order was placed. | creation timestamp |
| `quantity` | integer |  | quantity |

## Named filters

- `large_orders` Large orders: Orders over $100.
  ```json
  {"op":"compare","cmp":"gt","field":"orders.total","value":{"op":"literal","value":100}}
  ```
