<a id="sales_amount_ytd"></a>

# Metric: Sales Amount (YTD) (`sales_amount_ytd`)

"Sales Amount" year to date (by Date (Calendar)).

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Variant of: [Sales Amount](sales_amount.md) (ytd)
- Uses: [Sales Amount](sales_amount.md)

## IR

```json
{"op":"time","of":{"op":"metric","metric":"sales_amount"},"time_field":"calendar.date","transform":{"kind":"to_date","period":"year"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`metric`](../../ir-spec.md#metric), [`time`](../../ir-spec.md#time), [`time` transform `to_date`](../../ir-spec.md#time-to-date).

Field bindings:
- `calendar.date` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
TOTALYTD([Sales Amount],'Calendar'[Date])
```
