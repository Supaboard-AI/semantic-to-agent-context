<a id="margin"></a>

# Metric: Margin (`margin`)

Sum of Quantity × (Net Price − Unit Cost) in Sales.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)

## IR

```json
{"op":"aggregate","agg":"sum","dataset":"sales","expr":{"op":"multiply","args":[{"op":"field","field":"sales.quantity"},{"op":"subtract","args":[{"op":"field","field":"sales.net_price"},{"op":"field","field":"sales.unit_cost"}]}]}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field), [`add`, `subtract`, `multiply`, `negate`](../../ir-spec.md#arithmetic).

Field bindings:
- `sales.net_price` → sqlserver `contoso.dbo.sales.net_price` (bound)
- `sales.quantity` → sqlserver `contoso.dbo.sales.quantity` (bound)
- `sales.unit_cost` → sqlserver `contoso.dbo.sales.unit_cost` (bound)

## Original expression (dax)

```dax
SUMX ( Sales, Sales[Quantity] * ( Sales[Net Price] - Sales[Unit Cost] ) )
```
