<a id="sales_qty_by_delivery_date"></a>

# Metric: Sales Qty by Delivery Date (`sales_qty_by_delivery_date`)

"Sales Qty" using the relationship Delivery Date (Sales) → Date (Calendar).

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Uses: [Sales Qty](sales_qty.md)

## IR

```json
{"op":"in_context","modifiers":[{"op":"use_relationship","from":"sales.delivery_date","to":"calendar.date"}],"of":{"op":"metric","metric":"sales_qty"}}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`metric`](../../ir-spec.md#metric), [`in_context`](../../ir-spec.md#in-context), [`use_relationship` (in `in_context`)](../../ir-spec.md#use-relationship).

Field bindings:
- `calendar.date` → unbound: the physical location is unknown; query Power BI or tell the user
- `sales.delivery_date` → unbound: the physical location is unknown; query Power BI or tell the user

## Original expression (dax)

```dax
CALCULATE([Sales Qty], USERELATIONSHIP('Sales'[Delivery Date],'Calendar'[Date]))
```
