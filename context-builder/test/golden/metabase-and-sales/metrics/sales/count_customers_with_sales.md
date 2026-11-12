<a id="count_customers_with_sales"></a>

# Metric: # Customers (with Sales) (`count_customers_with_sales`)

(Number of distinct CustomerKey values in Sales) plus (if (Number of rows in Sales, counting only rows where CustomerKey is empty) > 0 then 1, otherwise 0).

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)

## IR

```json
{"op":"add","args":[{"op":"aggregate","agg":"count_distinct","dataset":"sales","expr":{"op":"field","field":"sales.customer_key"}},{"op":"if","condition":{"op":"compare_values","cmp":"gt","left":{"op":"aggregate","agg":"count_rows","dataset":"sales","filter":{"op":"is_null","field":"sales.customer_key"}},"right":{"op":"literal","value":0}},"when_false":{"op":"literal","value":0},"when_true":{"op":"literal","value":1}}]}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`field`](../../ir-spec.md#field), [`literal`](../../ir-spec.md#literal), [`add`, `subtract`, `multiply`, `negate`](../../ir-spec.md#arithmetic), [`if`](../../ir-spec.md#if), [Comparisons: `compare`, `in`, `between`, `is_null`, `text`](../../ir-spec.md#comparisons), [Value conditions: `compare_values`, `is_blank`](../../ir-spec.md#value-conditions).

Field bindings:
- `sales.customer_key` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
DISTINCTCOUNT('Sales'[CustomerKey])
```
