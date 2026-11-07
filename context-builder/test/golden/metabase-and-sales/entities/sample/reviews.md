<a id="reviews"></a>

# Entity: Reviews (`reviews`)

One row per product review.

- Domain: [Sample Database](../../domains/sample.md)
- Binding: h2 `PUBLIC.REVIEWS` (bound)
- Primary key: id
- Join: [reviews](reviews.md).product_id → [products](products.md).id (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `id` | integer |  | primary key |
| `product_id` | integer |  | → products.id |
| `rating` | integer |  | score; values: 1, 2, 3, 4, 5 |
| `created_at` | datetime |  | creation timestamp |
