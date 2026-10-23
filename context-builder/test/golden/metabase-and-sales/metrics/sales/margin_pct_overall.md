<a id="margin_pct_overall"></a>

# Metric: Margin % Overall (`margin_pct_overall`)

("Margin %" ignoring all filters) rounded to 2 decimals.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Uses: [Margin %](margin_pct.md)

## IR

```json
{"op":"function","args":[{"op":"in_context","modifiers":[{"op":"remove_filters","scope":"all"}],"of":{"op":"metric","metric":"margin_pct"}},{"op":"literal","value":2}],"name":"round"}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`literal`](../../ir-spec.md#literal), [`function`](../../ir-spec.md#function), [`metric`](../../ir-spec.md#metric), [`in_context`](../../ir-spec.md#in-context), [`remove_filters` (in `in_context`)](../../ir-spec.md#remove-filters).

## Original expression (dax)

```dax
ROUND ( CALCULATE( [Margin %], REMOVEFILTERS () ), 2 )
```
