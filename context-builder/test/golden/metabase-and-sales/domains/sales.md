<a id="sales"></a>

# Domain: Sales (`sales`)

- Source: Power BI
- Data sources: Contoso DW (sqlserver, `contoso`, import)

## Entities

| Entity | Description | Key |
| --- | --- | --- |
| [Calendar](../entities/sales/calendar.md) `calendar` |  | date |
| [Customer](../entities/sales/customer.md) `customer` |  | customer_key |
| [Product](../entities/sales/product.md) `product` |  | product_key |
| [Sales](../entities/sales/sales.md) `sales` |  |  |
| [Store](../entities/sales/store.md) `store` |  | store_key |
| [Time Intelligence](../entities/sales/time_intelligence.md) `time_intelligence` |  |  |

## Joins

- [sales](../entities/sales/sales.md).customer_key → [customer](../entities/sales/customer.md).customer_key (many-to-one)
- [sales](../entities/sales/sales.md).delivery_date → [calendar](../entities/sales/calendar.md).date (many-to-one, inactive)
- [sales](../entities/sales/sales.md).order_date → [calendar](../entities/sales/calendar.md).date (many-to-one)
- [sales](../entities/sales/sales.md).product_key → [product](../entities/sales/product.md).product_key (many-to-one)
- [sales](../entities/sales/sales.md).store_key → [store](../entities/sales/store.md).store_key (many-to-one)

## Metrics

| Metric | Definition | Variants |
| --- | --- | --- |
| [# Customers](../metrics/sales/count_customers.md) `count_customers` | Number of rows in Customer. |  |
| [# Customers (with Sales)](../metrics/sales/count_customers_with_sales.md) `count_customers_with_sales` | (Number of distinct CustomerKey values in Sales) plus (if (Number of rows in Sales, counting only rows where CustomerKey is empty) > 0 then 1, otherwise 0). |  |
| [Margin](../metrics/sales/margin.md) `margin` | Sum of Quantity × (Net Price − Unit Cost) in Sales. |  |
| [Margin %](../metrics/sales/margin_pct.md) `margin_pct` | "Margin" divided by "Sales Amount". |  |
| [Margin % Overall](../metrics/sales/margin_pct_overall.md) `margin_pct_overall` | ("Margin %" ignoring all filters) rounded to 2 decimals. |  |
| [Red Sales](../metrics/sales/red_sales.md) `red_sales` | "Sales Amount" where Color (Product) = "Red". |  |
| [Sales Amount](../metrics/sales/sales_amount.md) `sales_amount` | Sum of Quantity × Net Price in Sales. | [delta_ly](../metrics/sales/sales_amount_delta_ly.md), [ly](../metrics/sales/sales_amount_ly.md), [pct_delta_ly](../metrics/sales/sales_amount_pct_delta_ly.md), [ytd](../metrics/sales/sales_amount_ytd.md), [ytd_ly](../metrics/sales/sales_amount_ytd_ly.md) |
| [Sales Amount (12M average)](../metrics/sales/sales_amount_12m_average.md) `sales_amount_12m_average` | Defined by a DAX expression that could not be translated; see the original expression. |  |
| [Sales Amount Avg per Day](../metrics/sales/sales_amount_avg_per_day.md) `sales_amount_avg_per_day` | "Sales Amount" computed per Date (Calendar), then averaged. |  |
| [Sales Qty](../metrics/sales/sales_qty.md) `sales_qty` | Sum of Quantity in Sales. |  |
| [Sales Qty by Delivery Date](../metrics/sales/sales_qty_by_delivery_date.md) `sales_qty_by_delivery_date` | "Sales Qty" using the relationship Delivery Date (Sales) → Date (Calendar). |  |

## Named filters

- `large_orders` on sales: {"op":"compare","cmp":"gte","field":"sales.quantity","value":{"op":"literal","value":10}}

## Calculation groups

- `time_intelligence` Time Intelligence (pick an item with [Time Intelligence](../entities/sales/time_intelligence.md)), precedence 1; each item rewrites the selected metric:
  - `ytd` YTD: the selected measure year to date (by Date (Calendar))
  - `py` PY: the selected measure for the same period one year earlier (by Date (Calendar))

## Parameters

- `metric_choice` Metric: switches the shown value between [Sales Amount](../metrics/sales/sales_amount.md), [Sales Amount (LY)](../metrics/sales/sales_amount_ly.md)

## Examples

- [What were sales last year?](../examples/sales/sales_last_year.md): [Sales Amount (LY)](../metrics/sales/sales_amount_ly.md)
