<a id="calendar"></a>

# Entity: Calendar (`calendar`)

- Domain: [Sales](../../domains/sales.md)
- Binding: unbound: the physical location is unknown; query Power BI or tell the user
- Primary key: date
- Join: [sales](sales.md).delivery_date → [calendar](calendar.md).date (many-to-one, inactive)
- Join: [sales](sales.md).order_date → [calendar](calendar.md).date (many-to-one)

| Field | Type | Meaning | Notes |
| --- | --- | --- | --- |
| `date` | date |  | primary key; time; unbound |
| `year` | integer |  | unbound |
| `month_year` | string |  | unbound |
