<a id="count_customers_with_sales"></a>

# Metric: # Customers (with Sales) (`count_customers_with_sales`)

Number of distinct CustomerKey values in Sales.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)

## IR

```json
{"op":"aggregate","agg":"count_distinct","dataset":"sales","expr":{"op":"field","field":"sales.customer_key"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field).

Field bindings:
- `sales.customer_key` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
DISTINCTCOUNT('Sales'[CustomerKey])
```
