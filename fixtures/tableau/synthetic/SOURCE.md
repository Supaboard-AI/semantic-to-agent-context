# Synthetic Sales data source and workbook

Hand-written for this project (2026-11-12), not taken from anywhere, because Tableau's Superstore
sample has no clear redistribution license. It follows Superstore's shape (orders, customers,
products, returns) and covers:

- `model/Sales.tds`: a published data source on Postgres with an extract flag; logical tables with
  relationships (two with a unique key on one end, one without); a physical join inside Products;
  a custom SQL table (Returns); metadata records with feature-flagged `object-id`s; calculations
  (ratio, `COUNTD`, `SUM(IF … END)`, a `FIXED` LOD, `RUNNING_SUM`, `MEDIAN`, a reference by
  internal name, a parameter-driven boolean, `USERNAME()`, one that does not parse); a range and a
  list parameter; a categorical bin; a drill path; a folder; `<desc>` descriptions; a user filter
  and a fixed data source filter.
- `model/Sales Dashboard.twb`: a workbook on the published source (`sqlproxy`) with two
  workbook-local calculations and a workbook parameter, an embedded direct-connect copy of the
  same source (deduplicated), five worksheets (bar, line, text table, map, one off any
  dashboard) and a dashboard with a text zone, a filter control and a parameter control.
- `packaged/`: the same two files zipped as `.tdsx` and `.twbx` (the `.twbx` also holds a dummy
  `Data/Extracts/sales.hyper`, which the driver never reads).

The XML follows Tableau 2024.2 files as far as we know them; Tableau publishes no schema, so some
details (`unique-key` on relationship end points, zone units) are unverified.

**License:** Apache-2.0, with the rest of the repository. Hosts and names are fictional.
