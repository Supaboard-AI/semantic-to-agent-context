<a id="store"></a>

# Entity: Store (`store`)

- Domain: [Sales](../../domains/sales.md)
- Binding: unbound: the physical location is unknown; query Power BI or tell the user
- Primary key: store_key
- Join: [sales](sales.md).store_key → [store](store.md).store_key (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `store_key` (StoreKey) | integer |  | primary key; unbound |
| `store_code` | string |  | unbound |
