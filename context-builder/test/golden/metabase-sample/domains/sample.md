<a id="sample"></a>

# Domain: Sample Database (`sample`)

Sample Company's orders, products, customers and reviews.

- Source: Metabase
- Data sources: Sample Database (h2, direct)

## Entities

| Entity | Description | Key |
| --- | --- | --- |
| [Customer lifetime value](../entities/sample/customer_lifetime_value.md) `customer_lifetime_value` | Total spend per customer. |  |
| [Orders](../entities/sample/orders.md) `orders` | One row per order. | id |
| [People](../entities/sample/people.md) `people` | One row per customer account. | id |
| [Products](../entities/sample/products.md) `products` | One row per product in the catalog. | id |
| [Reviews](../entities/sample/reviews.md) `reviews` | One row per product review. | id |

## Joins

- [customer_lifetime_value](../entities/sample/customer_lifetime_value.md).user_id → [people](../entities/sample/people.md).id (many-to-one)
- [orders](../entities/sample/orders.md).product_id → [products](../entities/sample/products.md).id (many-to-one)
- [orders](../entities/sample/orders.md).user_id → [people](../entities/sample/people.md).id (many-to-one)
- [reviews](../entities/sample/reviews.md).product_id → [products](../entities/sample/products.md).id (many-to-one)

## Metrics

| Metric | Definition | Variants |
| --- | --- | --- |
| [Average order value](../metrics/sample/average_order_value.md) `average_order_value` | (Sum of Total in Orders) divided by (Number of rows in Orders). |  |
| [Order count](../metrics/sample/order_count.md) `order_count` | Number of rows in Orders. |  |
| [Repeat customer rate](../metrics/sample/repeat_customer_rate.md) `repeat_customer_rate` | Share of customers with more than one order. |  |
| [Revenue](../metrics/sample/revenue.md) `revenue` | Total billed amount of all orders, including tax. |  |
| [Widget revenue](../metrics/sample/widget_revenue.md) `widget_revenue` | Sum of Total in Orders, counting only rows where Category (Products) = "Widget". |  |

## Named filters

- `large_orders` on orders: Orders over $100.

## Examples

- [Orders by customer source](../examples/sample/orders_by_customer_source.md): [Order count](../metrics/sample/order_count.md) by [people.source](../entities/sample/people.md)
- [Revenue by product category](../examples/sample/revenue_by_product_category.md): [Revenue](../metrics/sample/revenue.md) by [products.category](../entities/sample/products.md)
