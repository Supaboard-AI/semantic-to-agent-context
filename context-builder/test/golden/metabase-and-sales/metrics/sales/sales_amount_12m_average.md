<a id="sales_amount_12m_average"></a>

# Metric: Sales Amount (12M average) (`sales_amount_12m_average`)

Defined by a DAX expression that could not be translated; see the original expression.

- Domain: [Sales](../../domains/sales.md) · defined on [Sales](../../entities/sales/sales.md)
- Hidden in Power BI.

## IR

No IR ([opaque](../../ir-spec.md#opaque)): AVERAGEX over DATESINPERIOD months is not mapped yet. Reuse the source query if there is one, else the original expression, else say this metric can't be answered reliably. Never guess the missing logic.

## Original expression (dax)

```dax
VAR v_selDate = MAX ( 'Calendar'[Date] ) VAR v_period = DATESINPERIOD ( 'Calendar'[Date], v_selDate, -12, MONTH ) …
```
