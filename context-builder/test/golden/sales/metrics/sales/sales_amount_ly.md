<a id="sales_amount_ly"></a>

# Metric: Sales Amount (LY) (`sales_amount_ly`)

Sales Amount Last Year considering a full month

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Variant of: [Sales Amount](sales_amount.md) (ly)
- Uses: [Sales Amount](sales_amount.md)
- Examples: [What were sales last year?](../../examples/sales/sales_last_year.md)

## IR

```json
{"op":"time","of":{"op":"metric","metric":"sales_amount"},"time_field":"calendar.date","transform":{"kind":"shift","offset":-1,"period":"year"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`metric`](../../ir-spec.md#metric), [`time`](../../ir-spec.md#time), [`time` transform `shift`](../../ir-spec.md#time-shift).

Field bindings:
- `calendar.date` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
CALCULATE([Sales Amount], SAMEPERIODLASTYEAR('Calendar'[Date]))
```
