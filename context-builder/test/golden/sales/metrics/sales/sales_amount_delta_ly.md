<a id="sales_amount_delta_ly"></a>

# Metric: Sales Amount  (Δ LY) (`sales_amount_delta_ly`)

"Sales Amount" minus "Sales Amount (LY)".

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Variant of: [Sales Amount](sales_amount.md) (delta_ly)
- Uses: [Sales Amount](sales_amount.md), [Sales Amount (LY)](sales_amount_ly.md)

## IR

```json
{"op":"subtract","args":[{"op":"metric","metric":"sales_amount"},{"op":"metric","metric":"sales_amount_ly"}]}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`add`, `subtract`, `multiply`, `negate`](../../ir-spec.md#arithmetic), [`metric`](../../ir-spec.md#metric).

## Original expression (dax)

```dax
[Sales Amount] - [Sales Amount (LY)]
```
