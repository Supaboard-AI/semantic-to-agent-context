# Sales (PBIP / TMDL)

- **Origin:** https://github.com/microsoft/Analysis-Services, folder `pbidevmode/fabricps-pbip/SamplePBIP/`
- **Commit:** `d3ccb5032c9029b097276b88412f7b61df6e73b8` (2026-07-08)
- **License:** MIT, Copyright (c) 2016 Microsoft. See [LICENSE](./LICENSE).
- **Changes:** copied into `model/` unchanged, except that two images (`.jpg`) under `Sales.Report/StaticResources/` were left out.

## Why it is here

A Power BI Project with a TMDL semantic model and a PBIR-legacy `report.json`. Its data is the Contoso-style sales sample from `pbi-tools/sales-sample`, loaded over HTTP from CSV files (Import mode). It covers:

- 11 tables and 29 measures, with relationships, hierarchies, descriptions and display folders
- calculation groups (`Time Intelligence`, `Smart Calcs`) and field parameters (`Parameter - Measure`, `Parameter - Dimension`)
- RLS roles (`roles/Stores Cluster 1.tmdl`, `roles/Stores Cluster 2.tmdl`)
- Power Query (M) expressions and parameters: Import-mode migration blockers
- a report (`Sales.Report/report.json`) for `extractPresentation`

Used by: the DAX parser regression tests and the Power BI driver saved-sample tests (docs/task-manager.md item 5).
