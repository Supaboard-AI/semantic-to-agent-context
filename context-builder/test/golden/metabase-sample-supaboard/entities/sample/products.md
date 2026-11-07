<a id="products"></a>

# Entity: Products (`products`)

One row per product in the catalog.

- Domain: [Sample Database](../../domains/sample.md)
- Binding: h2 `PUBLIC.PRODUCTS` (bound)
- Primary key: id
- Join: [orders](orders.md).product_id → [products](products.md).id (many-to-one)
- Join: [reviews](reviews.md).product_id → [products](products.md).id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `title` | string |  | title |
| `category` | string | One of Doohickey, Gadget, Gizmo or Widget. | category; values: Doohickey, Gadget, Gizmo, Widget |
| `vendor` | string |  | company |
| `price` | decimal |  | currency |
| `rating` | decimal |  | score |
