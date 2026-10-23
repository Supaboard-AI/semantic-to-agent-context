<a id="red_sales"></a>

# Metric: Red Sales (`red_sales`)

"Sales Amount" where Color (Product) = "Red".

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Uses: [Sales Amount](sales_amount.md)

## IR

```json
{"op":"in_context","modifiers":[{"op":"set_filter","mode":"replace","predicate":{"op":"compare","cmp":"eq","field":"product.color","value":{"op":"literal","value":"Red"}}}],"of":{"op":"metric","metric":"sales_amount"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`literal`](../../ir-spec.md#literal), [`metric`](../../ir-spec.md#metric), [`in_context`](../../ir-spec.md#in-context), [`set_filter` (in `in_context`)](../../ir-spec.md#set-filter), [Comparisons: `compare`, `in`, `between`, `is_null`, `text`](../../ir-spec.md#comparisons).

Field bindings:
- `product.color` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
CALCULATE([Sales Amount], 'Product'[Color] = "Red")
```
