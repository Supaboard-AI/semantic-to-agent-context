<!-- s2ac dashboard prompt, spec 1.0; source metabase "sample", dashboard:2 -->

# Build the dashboard "Sales overview"

Rebuild the Metabase dashboard "Sales overview" as one Supaboard dashboard with 2 page(s) (tabs): "Overview", "Orders". Its description: Revenue and orders at a glance.

## How to build it

- Use the metrics and tables in this agent's knowledge (the business context). Look each metric up by its ID: its section is `metrics/sample/<id>.md`. Use the metric exactly as defined there; don't redefine it or invent one.
- For each widget, write the query from the metric's IR (see `ir-spec.md`) and the dimensions below, run it with `query_data` (`query_mongo` where the widget says MongoDB), then add it with `add_widget` using that result. Text widgets use `add_text_widget`.
- Create the dashboard with `create_dashboard`, passing all pages at once. Then build each page in order.
- Positions are on the 48-column grid (rows are 30 px), scaled from the original layout, so they are approximate. Apply them with `set_layout` once a page's widgets exist.
- Create each listed filter with `add_filter` on its page and apply it to every widget on that page that has the field.

## Page 1: Overview

Filters to create with `add_filter`:
- "Category" on Category (Products), multiple values
- "Order date" on Created At (Orders), relative date (e.g. last 30 days)

### 1. Revenue
- Build with: a KPI widget
- Shows: `revenue_2` "Revenue"
- Position: x 0, y 0, w 12, h 6

### 2. Revenue by category
- Build with: a chart, `preferred_chart` "column"
- Shows: `revenue_2` "Revenue"
- By: Category (Products)
- Position: x 12, y 0, w 24, h 12

## Page 2: Orders

### 1. Recent orders
- Build with: a table widget
- Shows: the rows themselves, not aggregated
- Sort: Created At (Orders) descending
- Limit: the first 10 rows
- Position: x 0, y 0, w 48, h 16

### 2. Orders by customer source
- Build with: a chart, `preferred_chart` "bar"
- Shows: `order_count` "Order count"
- By: Source (People)
- Position: x 0, y 16, w 24, h 12

## Manual steps

Tell the user these widgets need building by hand; leave their place free:
- Page "Overview", "Text" (text, at x 0, y 6, w 12, h 6): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Orders", "Customer lifetime value" (table, at x 24, y 16, w 24, h 12): its definition wasn't kept (e.g. a native query or an image); rebuild it from the original dashboard.

## Done when

- The dashboard "Sales overview" has 2 page(s), in this order: "Overview", "Orders".
- "Overview" / "Revenue": a KPI showing `revenue_2` "Revenue".
- "Overview" / "Revenue by category": a chart "column" showing `revenue_2` "Revenue".
- "Overview" has 2 widget(s) built from this prompt.
- "Orders" / "Recent orders": a table.
- "Orders" / "Orders by customer source": a chart "bar" showing `order_count` "Order count".
- "Orders" has 2 widget(s) built from this prompt.
- Every filter listed above exists on its page and applies to the widgets with its field.
- Check the result with `get_dashboard` and `screenshot_dashboard`, fix any difference from this list, then tell the user what was built and what is left for them.
