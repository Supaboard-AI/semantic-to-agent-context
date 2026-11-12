# Semantic layer: agent context

> Semantic layer from Power BI source `sales`, Metabase source `sample`: 11 entities, 21 metrics.
> Each metric file has the metric's IR; [ir-spec.md](ir-spec.md) says how to turn IR into a query.

## How to use

- Find the metric below or in a domain file, open its file, and write the query from its IR and field bindings.
- If a metric isn't listed, say so. Don't invent one.
- If a metric has no complete IR, follow its file's instructions. Never guess its logic.
- [glossary.md](glossary.md) maps synonyms to metrics, entities and fields.

## Rules

**Sales:** Amounts are in EUR.

## Metrics

| Metric | Definition | Domain |
| --- | --- | --- |
| [Revenue](metrics/sample/revenue.md) | Total billed amount of all orders, including tax. | [Sample Database](domains/sample.md) |
| [Sales Amount](metrics/sales/sales_amount.md) | Sum of Quantity × Net Price in Sales. Variants: delta_ly, ly, pct_delta_ly, ytd, ytd_ly. | [Sales](domains/sales.md) |
| [Order count](metrics/sample/order_count.md) | Number of rows in Orders. | [Sample Database](domains/sample.md) |
| [Average order value](metrics/sample/average_order_value.md) | (Sum of Total in Orders) divided by (Number of rows in Orders). | [Sample Database](domains/sample.md) |
| [Repeat customer rate](metrics/sample/repeat_customer_rate.md) | Share of customers with more than one order. | [Sample Database](domains/sample.md) |
| [Widget revenue](metrics/sample/widget_revenue.md) | Sum of Total in Orders, counting only rows where Category (Products) = "Widget". | [Sample Database](domains/sample.md) |
| [# Customers](metrics/sales/count_customers.md) | Number of rows in Customer. | [Sales](domains/sales.md) |
| [# Customers (with Sales)](metrics/sales/count_customers_with_sales.md) | (Number of distinct CustomerKey values in Sales) plus (if (Number of rows in Sales, counting only rows where CustomerKey is empty) > 0 then 1, otherwise 0). | [Sales](domains/sales.md) |
| [Margin](metrics/sales/margin.md) | Sum of Quantity × (Net Price − Unit Cost) in Sales. | [Sales](domains/sales.md) |
| [Margin %](metrics/sales/margin_pct.md) | "Margin" divided by "Sales Amount". | [Sales](domains/sales.md) |
| [Margin % Overall](metrics/sales/margin_pct_overall.md) | ("Margin %" ignoring all filters) rounded to 2 decimals. | [Sales](domains/sales.md) |
| [Red Sales](metrics/sales/red_sales.md) | "Sales Amount" where Color (Product) = "Red". | [Sales](domains/sales.md) |
| [Sales Amount Avg per Day](metrics/sales/sales_amount_avg_per_day.md) | "Sales Amount" computed per Date (Calendar), then averaged. | [Sales](domains/sales.md) |
| [Sales Qty](metrics/sales/sales_qty.md) | Sum of Quantity in Sales. | [Sales](domains/sales.md) |
| [Sales Qty by Delivery Date](metrics/sales/sales_qty_by_delivery_date.md) | "Sales Qty" using the relationship Delivery Date (Sales) → Date (Calendar). | [Sales](domains/sales.md) |

## Terms in more than one source

- "revenue": [Sales Amount](metrics/sales/sales_amount.md) (Power BI `sales`), [Revenue](metrics/sample/revenue.md) (Metabase `sample`): **differ**. Ask the user which one they mean.

## Domains

- [Sales](domains/sales.md): calendar, customer, product, sales, store, time_intelligence; 16 metrics
- [Sample Database](domains/sample.md): customer_lifetime_value, orders, people, products, reviews; 5 metrics
