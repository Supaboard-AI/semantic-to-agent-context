# Sales: agent context

> Semantic layer from Power BI source `sales`: 6 entities, 16 metrics.
> Each metric file has the metric's IR; [ir-spec.md](ir-spec.md) says how to turn IR into a query.

## How to use

- Find the metric below or in a domain file, open its file, and write the query from its IR and field bindings.
- If a metric isn't listed, say so. Don't invent one.
- If a metric has no complete IR, follow its file's instructions. Never guess its logic.

## Metrics

| Metric | Definition | Domain |
| --- | --- | --- |
| [Sales Amount](metrics/sales/sales_amount.md) | Sum of Quantity × Net Price in Sales. Variants: delta_ly, ly, pct_delta_ly, ytd, ytd_ly. | [Sales](domains/sales.md) |
| [# Customers](metrics/sales/count_customers.md) | Number of rows in Customer. | [Sales](domains/sales.md) |
| [# Customers (with Sales)](metrics/sales/count_customers_with_sales.md) | (Number of distinct CustomerKey values in Sales) plus (if (Number of rows in Sales, counting only rows where CustomerKey is empty) > 0 then 1, otherwise 0). | [Sales](domains/sales.md) |
| [Margin](metrics/sales/margin.md) | Sum of Quantity × (Net Price − Unit Cost) in Sales. | [Sales](domains/sales.md) |
| [Margin %](metrics/sales/margin_pct.md) | "Margin" divided by "Sales Amount". | [Sales](domains/sales.md) |
| [Margin % Overall](metrics/sales/margin_pct_overall.md) | ("Margin %" ignoring all filters) rounded to 2 decimals. | [Sales](domains/sales.md) |
| [Red Sales](metrics/sales/red_sales.md) | "Sales Amount" where Color (Product) = "Red". | [Sales](domains/sales.md) |
| [Sales Amount Avg per Day](metrics/sales/sales_amount_avg_per_day.md) | "Sales Amount" computed per Date (Calendar), then averaged. | [Sales](domains/sales.md) |
| [Sales Qty](metrics/sales/sales_qty.md) | Sum of Quantity in Sales. | [Sales](domains/sales.md) |
| [Sales Qty by Delivery Date](metrics/sales/sales_qty_by_delivery_date.md) | "Sales Qty" using the relationship Delivery Date (Sales) → Date (Calendar). | [Sales](domains/sales.md) |

## Domains

- [Sales](domains/sales.md): calendar, customer, product, sales, store, time_intelligence; 16 metrics
