# Sample Database: agent context

> Semantic layer from Metabase source `sample`: 5 entities, 5 metrics.
> Each metric file has the metric's IR; [ir-spec.md](ir-spec.md) says how to turn IR into a query.

## How to use

- Find the metric below or in a domain file, open its file, and write the query from its IR and field bindings.
- If a metric isn't listed, say so. Don't invent one.
- If a metric has no complete IR, follow its file's instructions. Never guess its logic.

## Metrics

| Metric | Definition | Domain |
| --- | --- | --- |
| [Revenue](metrics/sample/revenue.md) | Total billed amount of all orders, including tax. | [Sample Database](domains/sample.md) |
| [Order count](metrics/sample/order_count.md) | Number of rows in Orders. | [Sample Database](domains/sample.md) |
| [Average order value](metrics/sample/average_order_value.md) | (Sum of Total in Orders) divided by (Number of rows in Orders). | [Sample Database](domains/sample.md) |
| [Repeat customer rate](metrics/sample/repeat_customer_rate.md) | Share of customers with more than one order. | [Sample Database](domains/sample.md) |
| [Widget revenue](metrics/sample/widget_revenue.md) | Sum of Total in Orders, counting only rows where Category (Products) = "Widget". | [Sample Database](domains/sample.md) |

## Domains

- [Sample Database](domains/sample.md): customer_lifetime_value, orders, people, products, reviews; 5 metrics
