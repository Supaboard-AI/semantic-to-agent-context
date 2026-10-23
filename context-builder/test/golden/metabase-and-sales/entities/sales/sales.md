<a id="sales"></a>

# Entity: Sales (`sales`)

- Domain: [Sales](../../domains/sales.md)
- Binding: sqlserver `contoso.dbo.sales` (bound)
- Join: [sales](sales.md).customer_key → [customer](customer.md).customer_key (many-to-one)
- Join: [sales](sales.md).delivery_date → [calendar](calendar.md).date (many-to-one, inactive)
- Join: [sales](sales.md).order_date → [calendar](calendar.md).date (many-to-one)
- Join: [sales](sales.md).product_key → [product](product.md).product_key (many-to-one)
- Join: [sales](sales.md).store_key → [store](store.md).store_key (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `quantity` | integer |  |  |
| `net_price` | decimal |  |  |
| `unit_cost` | decimal |  |  |
| `customer_key` (CustomerKey) | integer |  | → customer.customer_key; hidden; unbound |
| `product_key` (ProductKey) | integer |  | → product.product_key; hidden; unbound |
| `store_key` (StoreKey) | integer |  | → store.store_key; hidden; unbound |
| `order_date` | date |  | → calendar.date; time; unbound |
| `delivery_date` | date |  | → calendar.date; time; unbound |

## Named filters

- `large_orders` Large orders
  ```json
  {"op":"compare","cmp":"gte","field":"sales.quantity","value":{"op":"literal","value":10}}
  ```
