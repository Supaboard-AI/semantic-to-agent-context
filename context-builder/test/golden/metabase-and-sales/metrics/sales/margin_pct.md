<a id="margin_pct"></a>

# Metric: Margin % (`margin_pct`)

"Margin" divided by "Sales Amount".

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Uses: [Margin](margin.md), [Sales Amount](sales_amount.md)

## IR

```json
{"op":"divide","denominator":{"op":"metric","metric":"sales_amount"},"numerator":{"op":"metric","metric":"margin"},"on_zero":"null"}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [Null semantics (`null_semantics`)](../../ir-spec.md#null-semantics), [`divide`](../../ir-spec.md#divide), [`metric`](../../ir-spec.md#metric).

## Original expression (dax)

```dax
DIVIDE ( [Margin], [Sales Amount] )
```
