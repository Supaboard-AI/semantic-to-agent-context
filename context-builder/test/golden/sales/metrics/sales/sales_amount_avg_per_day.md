<a id="sales_amount_avg_per_day"></a>

# Metric: Sales Amount Avg per Day (`sales_amount_avg_per_day`)

"Sales Amount" computed per Date (Calendar), then averaged.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Uses: [Sales Amount](sales_amount.md)

## IR

```json
{"op":"iterate","agg":"avg","of":{"op":"metric","metric":"sales_amount"},"over":["calendar.date"]}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate), [`metric`](../../ir-spec.md#metric), [`iterate`](../../ir-spec.md#iterate).

Field bindings:
- `calendar.date` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
AVERAGEX(VALUES('Calendar'[Date]), [Sales Amount])
```
