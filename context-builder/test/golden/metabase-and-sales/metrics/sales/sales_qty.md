<a id="sales_qty"></a>

# Metric: Sales Qty (`sales_qty`)

Sum of Quantity in Sales.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Type: #,##0

## IR

```json
{"op":"aggregate","agg":"sum","dataset":"sales","expr":{"op":"field","field":"sales.quantity"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field).

Field bindings:
- `sales.quantity` → sqlserver `contoso.dbo.sales.quantity` (bound)

## Original expression (dax)

```dax
sum('Sales'[Quantity])
```
