<a id="customer"></a>

# Entity: Customer (`customer`)

- Domain: [Sales](../../domains/sales.md)
- Binding: unbound: the physical location is unknown; query Power BI or tell the user
- Primary key: customer_key
- Join: [sales](sales.md).customer_key → [customer](customer.md).customer_key (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `customer_key` (CustomerKey) | integer |  | primary key; unbound |
| `customer` | string |  | unbound |
