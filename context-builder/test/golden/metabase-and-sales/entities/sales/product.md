<a id="product"></a>

# Entity: Product (`product`)

- Domain: [Sales](../../domains/sales.md)
- Binding: unbound: the physical location is unknown; query Power BI or tell the user
- Primary key: product_key
- Join: [sales](sales.md).product_key → [product](product.md).product_key (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `product_key` (ProductKey) | integer |  | primary key; unbound |
| `product` | string |  | unbound |
| `color` | string |  | unbound |
| `brand` | string |  | unbound |
