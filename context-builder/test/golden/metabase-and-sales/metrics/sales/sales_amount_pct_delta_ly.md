<a id="sales_amount_pct_delta_ly"></a>

# Metric: Sales Amount  (% Δ LY) (`sales_amount_pct_delta_ly`)

("Sales Amount" minus "Sales Amount (LY)") divided by "Sales Amount (LY)".

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Variant of: [Sales Amount](sales_amount.md) (pct_delta_ly)
- Uses: [Sales Amount](sales_amount.md), [Sales Amount (LY)](sales_amount_ly.md)

## IR

```json
{"op":"divide","denominator":{"op":"metric","metric":"sales_amount_ly"},"numerator":{"op":"subtract","args":[{"op":"metric","metric":"sales_amount"},{"op":"metric","metric":"sales_amount_ly"}]},"on_zero":"null"}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [Null semantics (`null_semantics`)](../../ir-spec.md#null-semantics), [`add`, `subtract`, `multiply`, `negate`](../../ir-spec.md#arithmetic), [`divide`](../../ir-spec.md#divide), [`metric`](../../ir-spec.md#metric).

## Original expression (dax)

```dax
var ly =[Sales Amount (LY)]
return
DIVIDE(
        [Sales Amount]- ly,
        ly
    )
```
