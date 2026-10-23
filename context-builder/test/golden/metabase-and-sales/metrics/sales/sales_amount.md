<a id="sales_amount"></a>

# Metric: Sales Amount (`sales_amount`)

Sum of Quantity × Net Price in Sales.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Status: certified
- Usage: 120 views
- Synonyms: revenue
- Variants: [delta_ly](sales_amount_delta_ly.md) · [ly](sales_amount_ly.md) · [pct_delta_ly](sales_amount_pct_delta_ly.md) · [ytd](sales_amount_ytd.md) · [ytd_ly](sales_amount_ytd_ly.md)

## IR

```json
{"op":"aggregate","agg":"sum","dataset":"sales","expr":{"op":"multiply","args":[{"op":"field","field":"sales.quantity"},{"op":"field","field":"sales.net_price"}]}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field), [`add`, `subtract`, `multiply`, `negate`](../../ir-spec.md#arithmetic).

Field bindings:
- `sales.net_price` → sqlserver `contoso.dbo.sales.net_price` (bound)
- `sales.quantity` → sqlserver `contoso.dbo.sales.quantity` (bound)

## Original expression (dax)

```dax
SUMX('Sales', 'Sales'[Quantity] * 'Sales'[Net Price])
```
