<a id="count_customers"></a>

# Metric: # Customers (`count_customers`)

Number of rows in Customer.

- Domain: [Sales](../../domains/sales.md) · defined on [Customer](../../entities/sales/customer.md)

## IR

```json
{"op":"aggregate","agg":"count_rows","dataset":"customer"}
```

Read with [ir-spec.md](../../ir-spec.md#reading): [`aggregate`](../../ir-spec.md#aggregate).

## Original expression (dax)

```dax
COUNTROWS('Customer')
```
