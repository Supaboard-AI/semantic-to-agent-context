<!-- s2ac dashboard prompt, spec 1.0; source metabase "sample", dashboard:1 -->

# Build the dashboard "E-commerce Insights"

Rebuild the Metabase dashboard "E-commerce Insights" as one Supaboard dashboard with 3 page(s) (tabs): "Overview", "Portfolio Performance", "Website Analysis". Its description: Overview of sample data and hypothetical sales

## How to build it

- Use the metrics and tables in this agent's knowledge (the business context). Look each metric up by its ID: its section is `metrics/sample/<id>.md`. Use the metric exactly as defined there; don't redefine it or invent one.
- For each widget, write the query from the metric's IR (see `ir-spec.md`) and the dimensions below, run it with `query_data` (`query_mongo` where the widget says MongoDB), then add it with `add_widget` using that result. Text widgets use `add_text_widget`.
- Create the dashboard with `create_dashboard`, passing all pages at once. Then build each page in order.
- Positions are on the 48-column grid (rows are 30 px), scaled from the original layout, so they are approximate. Apply them with `set_layout` once a page's widgets exist.
- Create each listed filter with `add_filter` on its page and apply it to every widget on that page that has the field.

## Page 1: Overview

Filters to create with `add_filter`:
- "Date Range" on Created At (Orders), relative date (e.g. last 30 days)
- "Date Grouping" on Created At (Orders), pick the closest filter type
- "Product Category" on Category (Products), multiple values
- "Vendor" on Vendor (Products), multiple values

### 1. Revenue per quarter
- Build with: a KPI widget
- Shows: `revenue` "Revenue"
- By: Created At (Orders)
- Only where: Category (Products) is one of "Doohickey", "Gizmo", "Gadget", "Widget"
- Position: x 0, y 4, w 16, h 8

### 2. Revenue goal for this quarter
- Build with: a chart, `preferred_chart` "gauge"
- Shows: `revenue` "Revenue"
- Only where: Created At (Orders) is in the current quarter
- Position: x 16, y 4, w 18, h 8

### 3. Total orders this quarter
- Build with: a KPI widget
- Shows: Number of rows in Orders
- By: Created At (Orders)
- Only where: Category (Products) is one of "Doohickey", "Gadget", "Gizmo", "Widget" and Created At (Orders) is in the current quarter
- Position: x 34, y 4, w 14, h 8

### 4. Revenue and orders over time
- Build with: a chart, `preferred_chart` "combo"
- Shows: `revenue` "Revenue"; Sum of Quantity in Orders; Sum of Discount in Orders; Number of rows in Orders
- By: Created At (Orders), Category (Products)
- Only where: Created At (Orders) is in the current year or in the 2 years before it
- Position: x 0, y 12, w 48, h 16

### 5. Total orders by product category
- Build with: a chart, `preferred_chart` "pie"
- Shows: `number_of_orders` "Number of Orders"
- By: Category (Products)
- Position: x 0, y 32, w 24, h 14

### 6. Revenue by product category
- Build with: a chart, `preferred_chart` "column"
- Shows: `revenue` "Revenue"; Average of Total in Orders; Maximum of Total in Orders; Sum of Discount in Orders
- By: Created At (Orders), Category (Products)
- Only where: Created At (Orders) is in the 4 months before the current month
- Position: x 24, y 32, w 24, h 14

### 7. Orders by product category
- Build with: a chart, `preferred_chart` "line"
- Shows: `number_of_orders` "Number of Orders"
- By: Category (Products), Created At (Orders)
- Only where: Created At (Orders) is in the current year or in the 2 years before it
- Position: x 0, y 46, w 48, h 14

### 8. Orders according to sources per quarter
- Build with: a table widget, pivoted (first dimension as rows, the rest as columns)
- Shows: `revenue` "Revenue"
- By: Source (People), Created At (Orders)
- Only where: Created At (Orders) is in the current year or in the 2 years before it
- Position: x 0, y 60, w 48, h 16

## Page 2: Portfolio Performance

Filters to create with `add_filter`:
- "Product Category" on Category (Products), multiple values

### 1. Product breakdown
- Build with: a chart, `preferred_chart` "pie"
- Shows: Number of rows in Orders
- By: Title (Products), Category (Products)
- Not carried over: 1 later query stage(s), e.g. filters on the aggregated result, are not mapped. Ask the user how to handle it.
- Position: x 0, y 4, w 24, h 16

### 2. Order value distribution by category
- Build with: a chart; pick the Supaboard chart closest to the original "boxplot"
- Shows: Sum of Total in Orders
- By: Category (Products), ID (Orders)
- Only where: Created At (Orders) is in the 12 months before the current month and Category (Products) is one of "Doohickey", "Gadget", "Gizmo", "Widget" and Category (Products) is one of "Doohickey", "Gizmo", "Gadget", "Widget"
- Position: x 24, y 4, w 24, h 16

### 3. Best selling products
- Build with: a chart, `preferred_chart` "bar"
- Shows: Number of rows in Orders
- By: Title (Products), Category (Products)
- Only where: Title (Products) ≠ "Incredible Aluminum Knife"
- Not carried over: 1 later query stage(s), e.g. filters on the aggregated result, are not mapped. Ask the user how to handle it.
- Position: x 0, y 20, w 24, h 16

### 4. Revenue by state
- Build with: a chart, `preferred_chart` "map"
- Shows: Sum of Total in Orders + People
- By: State (Orders + People)
- Position: x 24, y 20, w 24, h 16

### 5. Total order amount vs. discount given
- Build with: a chart, `preferred_chart` "scatter"
- Shows: Sum of Total in Orders; Sum of Discount in Orders; Number of rows in Orders
- By: Created At (Orders), Quantity (Orders), Category (Products)
- Position: x 0, y 36, w 48, h 16

### 6. Product category orders per age
- Build with: a chart, `preferred_chart` "column"
- Shows: Number of rows in Orders + People
- By: Age (Orders + People), Category (Products)
- Position: x 0, y 52, w 48, h 12

### 7. Average product rating
- Build with: a chart, `preferred_chart` "gauge"
- Shows: Average of Rating in Products
- Position: x 0, y 68, w 20, h 14

### 8. Customer satisfaction per category
- Build with: a chart, `preferred_chart` "column"
- Shows: Number of rows in Orders
- By: Rating (Products), Category (Products)
- Only where: Title (Products) ≠ "Incredible Aluminum Knife"
- Sort: Rating (Products) descending
- Position: x 20, y 68, w 28, h 14

### 9. Customer survey responses
- Build with: a table widget
- Shows: the rows themselves, not aggregated
- Only where: Date Received (Feedback) is in the 12 months before the current month
- Sort: Date Received (Feedback) descending
- Position: x 0, y 82, w 48, h 20

## Page 3: Website Analysis

Filters to create with `add_filter`:
- "Date Range" on Created At (Accounts), relative date (e.g. last 30 days)

### 1. User flow diagram
- Build with: a chart, `preferred_chart` "sankey"
- Shows: Number of rows in Analytic Events
- By: Button Label (Analytic Events), Event (Analytic Events)
- Not carried over: 1 later query stage(s), e.g. filters on the aggregated result, are not mapped. Ask the user how to handle it.
- Position: x 0, y 4, w 48, h 14

### 2. Checkout funnel
- Build with: a chart, `preferred_chart` "funnel"
- Shows: Number of rows in Analytic Events
- By: Button Label (Analytic Events)
- Not carried over: 1 later query stage(s), e.g. filters on the aggregated result, are not mapped. Ask the user how to handle it.
- Position: x 0, y 18, w 28, h 14

### 3. Number of subscriptions
- Build with: a chart, `preferred_chart` "area"
- Shows: Number of rows in Analytic Events
- By: Button Label (Analytic Events), Timestamp (Analytic Events)
- Not carried over: 1 later query stage(s), e.g. filters on the aggregated result, are not mapped. Ask the user how to handle it.
- Position: x 28, y 18, w 20, h 14

### 4. Subscription seats over time
- Build with: a chart, `preferred_chart` "waterfall"
- Shows: Sum of Seats in Accounts
- By: Created At (Accounts)
- Not carried over: 1 later query stage(s), e.g. filters on the aggregated result, are not mapped. Ask the user how to handle it.
- Position: x 0, y 32, w 28, h 14

### 5. Most recent subscription
- Build with: a table widget
- Shows: the rows themselves, not aggregated
- Only where: Created At (Accounts) is in the 12 months before the current month
- Sort: Created At (Accounts) descending
- Position: x 28, y 32, w 20, h 12

## Manual steps

Tell the user these widgets need building by hand; leave their place free:
- Page "Overview", "Text" (heading, at x 0, y 0, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Overview", "Text" (text, at x 0, y 2, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Overview", "Text" (heading, at x 0, y 28, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Overview", "Text" (text, at x 0, y 30, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Portfolio Performance", "Text" (heading, at x 0, y 0, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Portfolio Performance", "Text" (text, at x 0, y 2, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Portfolio Performance", "Text" (heading, at x 0, y 64, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Portfolio Performance", "Text" (text, at x 0, y 66, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Website Analysis", "Text" (heading, at x 0, y 0, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Website Analysis", "Text" (text, at x 0, y 2, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Website Analysis", "link_29" (link, at x 28, y 44, w 20, h 2): its definition wasn't kept (e.g. a native query or an image); rebuild it from the original dashboard.
- Page "Website Analysis", "Text" (heading, at x 0, y 46, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Website Analysis", "Text" (text, at x 0, y 48, w 48, h 2): a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard.
- Page "Website Analysis", "iframe_31" (iframe, at x 0, y 50, w 48, h 20): its definition wasn't kept (e.g. a native query or an image); rebuild it from the original dashboard.

## Done when

- The dashboard "E-commerce Insights" has 3 page(s), in this order: "Overview", "Portfolio Performance", "Website Analysis".
- "Overview" / "Revenue per quarter": a KPI showing `revenue` "Revenue".
- "Overview" / "Revenue goal for this quarter": a chart "gauge" showing `revenue` "Revenue".
- "Overview" / "Total orders this quarter": a KPI showing Number of rows in Orders.
- "Overview" / "Revenue and orders over time": a chart "combo" showing `revenue` "Revenue"; Sum of Quantity in Orders; Sum of Discount in Orders; Number of rows in Orders.
- "Overview" / "Total orders by product category": a chart "pie" showing `number_of_orders` "Number of Orders".
- "Overview" / "Revenue by product category": a chart "column" showing `revenue` "Revenue"; Average of Total in Orders; Maximum of Total in Orders; Sum of Discount in Orders.
- "Overview" / "Orders by product category": a chart "line" showing `number_of_orders` "Number of Orders".
- "Overview" / "Orders according to sources per quarter": a table showing `revenue` "Revenue".
- "Overview" has 8 widget(s) built from this prompt.
- "Portfolio Performance" / "Product breakdown": a chart "pie" showing Number of rows in Orders.
- "Portfolio Performance" / "Order value distribution by category": a chart close to "boxplot" showing Sum of Total in Orders.
- "Portfolio Performance" / "Best selling products": a chart "bar" showing Number of rows in Orders.
- "Portfolio Performance" / "Revenue by state": a chart "map" showing Sum of Total in Orders + People.
- "Portfolio Performance" / "Total order amount vs. discount given": a chart "scatter" showing Sum of Total in Orders; Sum of Discount in Orders; Number of rows in Orders.
- "Portfolio Performance" / "Product category orders per age": a chart "column" showing Number of rows in Orders + People.
- "Portfolio Performance" / "Average product rating": a chart "gauge" showing Average of Rating in Products.
- "Portfolio Performance" / "Customer satisfaction per category": a chart "column" showing Number of rows in Orders.
- "Portfolio Performance" / "Customer survey responses": a table.
- "Portfolio Performance" has 9 widget(s) built from this prompt.
- "Website Analysis" / "User flow diagram": a chart "sankey" showing Number of rows in Analytic Events.
- "Website Analysis" / "Checkout funnel": a chart "funnel" showing Number of rows in Analytic Events.
- "Website Analysis" / "Number of subscriptions": a chart "area" showing Number of rows in Analytic Events.
- "Website Analysis" / "Subscription seats over time": a chart "waterfall" showing Sum of Seats in Accounts.
- "Website Analysis" / "Most recent subscription": a table.
- "Website Analysis" has 5 widget(s) built from this prompt.
- Every filter listed above exists on its page and applies to the widgets with its field.
- Check the result with `get_dashboard` and `screenshot_dashboard`, fix any difference from this list, then tell the user what was built and what is left for them.
