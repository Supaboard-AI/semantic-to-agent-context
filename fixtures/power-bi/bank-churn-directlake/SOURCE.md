# Bank Customer Churn Analysis (Direct Lake, TMDL)

- **Origin:** https://github.com/microsoft/fabric-samples, folder `docs-samples/data-science/enrich-powerbi-report-with-machine-learning/Bank Customer Churn Analysis/Bank Customer Churn Analysis/`
- **Commit:** `4a00c1d5375b14e38e547a55997d473e9cf25ee6` (2026-10-08)
- **License:** MIT, Copyright (c) Microsoft Corporation. See [LICENSE](./LICENSE).
- **Changes:** only the `.SemanticModel` and `.Report` folders were copied, into `model/`, unchanged. Notebooks, the lakehouse, the dataflow and the ML items were left out.

## Why it is here

A small Fabric semantic model in **Direct Lake** mode over a OneLake lakehouse: one table (`churn`) with 4 measures, plus a report. It covers a storage mode and data-source kind (`AzureStorage.DataLake`) that the Sales sample does not, for data-source and binding status tests (ADR-10).

The OneLake URL in `expressions.tmdl` contains Microsoft's workspace and item IDs from the public sample. They are not credentials.
