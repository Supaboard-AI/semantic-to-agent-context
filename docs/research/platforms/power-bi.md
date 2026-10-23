# Power BI / Microsoft Fabric — semantic model extraction

Research date: 2026-10-13. Scope: getting the semantic layer (tables, columns, measures, relationships, descriptions, security, AI metadata) out of Power BI / Fabric semantic models (formerly "datasets") for the connector → normalizer → context-builder pipeline. "Unverified" marks claims I could not confirm against Microsoft docs.

## TL;DR

- **Primary:** Fabric REST `semanticModels/{id}/getDefinition` (TMDL by default). It returns the full Tabular Object Model as text, plus a `Copilot/` folder with AI instructions, AI data schema and verified answers. It needs **read+write** on the model, which is the biggest adoption hurdle. ([API](https://learn.microsoft.com/en-us/rest/api/fabric/semanticmodel/items/get-semantic-model-definition), [definition format](https://learn.microsoft.com/en-us/rest/api/fabric/articles/item-management/definitions/semantic-model-definition))
- **Tenant-wide fallback/discovery:** the Admin Scanner API (`workspaces/getInfo?datasetSchema=true&datasetExpressions=true`). It needs one admin-approved service principal and no Premium, but it is lossy: no column descriptions, no display folders, no hierarchies, no calc groups, no perspectives, no synonyms, and relationships are often empty. ([getInfo](https://learn.microsoft.com/en-us/rest/api/power-bi/admin/workspace-info-post-workspace-info), [scanResult](https://learn.microsoft.com/en-us/rest/api/power-bi/admin/workspace-info-get-scan-result))
- **Offline path:** PBIP/TMDL files from Git (Fabric Git integration or a Desktop project). The format is the same as getDefinition, needs no API permissions, and is the best path for CI.
- Microsoft's own AI stack (Copilot, the Fabric data agent, the Power BI/Fabric IQ MCP) reads **the same model metadata plus "Prep data for AI"**. Those artifacts are extractable and are the highest-signal input for our context files.

## 1. Extraction methods

| Method | Endpoint / tool | Auth & permission | License / capacity | Returns |
|---|---|---|---|---|
| Fabric getDefinition | `POST api.fabric.microsoft.com/v1/workspaces/{ws}/semanticModels/{id}/getDefinition?format=TMDL\|TMSL` (long-running operation: 202 + `Location` + `Retry-After`) | User, service principal or managed identity; scope `SemanticModel.ReadWrite.All` or `Item.ReadWrite.All`; caller needs **read and write** on the model ([doc](https://learn.microsoft.com/en-us/rest/api/fabric/semanticmodel/items/get-semantic-model-definition)) | Not stated in the docs; works on Pro/shared workspaces is **unverified** | Full model as base64 parts: `definition/*.tmdl` (or `model.bim`), `definition.pbism`, `diagramLayout.json`, `.platform`, `Copilot/**` |
| Admin Scanner API | `GET admin/workspaces/modified` → `POST admin/workspaces/getInfo` (≤100 workspaces per call) → `GET scanStatus/{id}` → `GET scanResult/{id}` ([run guide](https://learn.microsoft.com/en-us/fabric/governance/metadata-scanning-run)) | Fabric admin, or a service principal in an allowed security group with **no** admin-consent Power BI permissions on the app ([setup](https://learn.microsoft.com/en-us/fabric/admin/metadata-scanning-setup)) | "No special license", covers non-Premium workspaces ([overview](https://learn.microsoft.com/en-us/fabric/governance/metadata-scanning-overview)) | Workspaces, items, lineage, endorsement, sensitivity label, and per model: tables, columns, measures (with DAX), M expressions, roles (RLS filters + members), `relationships[]` |
| XMLA endpoint + TOM/TMSL | `powerbi://api.powerbi.com/v1.0/myorg/<workspace>`; .NET TOM (`Microsoft.AnalysisServices.Tabular`), `TmdlSerializer.SerializeDatabaseToFolder` ([TMDL API](https://learn.microsoft.com/en-us/analysis-services/tmdl/tmdl-overview)) | **Write** permission (Contributor+, equivalent to AS database admin) to see full metadata. Build-only users are "database readers" and "cannot see internal semantic model metadata" ([XMLA doc](https://learn.microsoft.com/en-us/fabric/enterprise/powerbi/service-premium-connect-tools)) | Premium (P), PPU, Fabric F SKU or Embedded only, not shared/Pro capacity. Read-only XMLA is on by default; tenant setting "Allow XMLA endpoints…" must stay on | The entire TOM: everything in TMDL, live |
| DAX INFO functions / DMVs | `EVALUATE INFO.MEASURES()`, `INFO.VIEW.TABLES()`, `SELECT * FROM $SYSTEM.TMSCHEMA_MEASURES` over XMLA ([INFO funcs](https://learn.microsoft.com/en-us/dax/info-functions-dax)) | "Require semantic model admin permissions"; some need workspace admin | XMLA capacity. **Not** available through the REST `executeQueries` API: "MDX, INFO functions and DMV queries are not supported" ([executeQueries](https://learn.microsoft.com/en-us/rest/api/power-bi/datasets/execute-queries)) | Tabular rowsets: TABLES, COLUMNS, MEASURES, RELATIONSHIPS, HIERARCHIES, LEVELS, CALCULATIONGROUPS/ITEMS, PERSPECTIVE*, ROLES, TABLEPERMISSIONS, LINGUISTICMETADATA, ANNOTATIONS, KPIS, CULTURES, USERDEFINEDFUNCTIONS, and more |
| PBIP / Fabric Git integration | Read the `*.SemanticModel/definition/` folder from the repo ([PBIP doc](https://learn.microsoft.com/en-us/power-bi/developer/projects/projects-dataset)) | Repo access only | Git integration is a Fabric feature; Desktop PBIP is free | Same as getDefinition (TMDL); the report folder holds PBIR |
| Semantic Link (sempy) | `sempy.fabric.list_tables/list_measures/list_relationships/evaluate_dax`, TOM wrapper (`semantic-link-labs`) ([doc](https://learn.microsoft.com/en-us/fabric/data-science/read-write-power-bi-python)) | Runs in a **Fabric notebook** as the user | Fabric capacity; `evaluate_dax`/`read_table` need XMLA read-only | pandas DataFrames over TOM/DMVs. Useful for in-tenant jobs, not for an external SaaS connector |
| Power BI REST Get Datasets | `GET groups/{ws}/datasets` | Workspace member | Pro | Dataset-level fields only (id, name, configuredBy, refresh flags). **No schema**, so use it only for inventory |
| MCP servers | Authoring: `api.fabric.microsoft.com/v1/mcp/powerbi/authoring` (hosted, preview) or `@microsoft/powerbi-modeling-mcp` (local, GA). Consumption: `api.fabric.microsoft.com/v1/mcp/powerbi` (preview, being superseded by Fabric IQ) ([overview](https://learn.microsoft.com/en-us/power-bi/developer/mcp/mcp-servers-overview)) | Entra user (local also allows a service principal); tenant setting "Users can use the Power BI Model Context Protocol server endpoint" | Local authoring needs XMLA **read-write** for service models | Agent-facing tools, not a bulk export API. Consumption `Get Semantic Model Schema` returns tables, columns, measures, relationships, hierarchies + Copilot metadata ([doc](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-get-started)) |

## 2. Coverage matrix (what each method returns)

| Object | getDefinition / PBIP (TMDL) | XMLA TOM / INFO | Scanner API | Consumption MCP schema tool |
|---|---|---|---|---|
| Tables, columns (type, hidden, formatString, sortBy, summarizeBy, dataCategory) | yes | yes | yes (no `displayFolder`, no column description in `Column` schema) | yes |
| Measures + DAX + formatString | yes | yes | yes (needs DAX/mashup tenant switch) | yes (DAX inclusion unverified) |
| Table / measure descriptions | yes (`///` comments) | yes | table + measure only | unverified |
| Column descriptions | yes | yes | **no** (not in schema) | unverified |
| Display folders | yes | yes | no | unverified |
| Relationships (cardinality, cross-filter, active) | yes (`relationships.tmdl`) | yes | field exists, often `[]` in practice ([forum](https://community.fabric.microsoft.com/t5/Developer/Certain-dataset-tables-columns-are-not-returned-from-the-Admin/m-p/4310128/highlight/true)) | yes |
| Hierarchies / levels | yes | yes | no | yes |
| Calculation groups / items | yes | yes (`INFO.CALCULATIONITEMS`) | no (they appear as plain tables, unverified) | unverified |
| RLS roles + filter DAX | yes (`roles/*.tmdl`, no members) | yes | yes, **with members** (Entra UPNs/groups) | no |
| OLS | yes | yes | models with OLS return **no** sub-artifact metadata at all | no |
| Perspectives | yes | yes | no | no |
| Synonyms / linguistic schema (Q&A) | yes (`cultures/<locale>.tmdl` → `linguisticMetadata` JSON) | yes (`INFO.LINGUISTICMETADATA`) | no | partly, via Copilot metadata |
| M / partition source, parameters | yes | yes | yes (`source`, `expressions`) | no |
| DAX UDFs | yes (`functions.tmdl`) | yes | no | unverified |
| AI instructions / AI data schema / verified answers | yes (`Copilot/Instructions/instructions.md`, `Copilot/schema.json`, `Copilot/VerifiedAnswers/`, `examplePrompts.json`) | stored in LSDL, raw format unverified | no | yes ("Copilot tooling metadata") |
| Reports / visuals | separate: Report `getDefinition?format=PBIR` (unverified, [secondary](https://mcpservers.org/agent-skills/microsoft/skills-for-fabric/powerbi-report-management)) | no | report ids/names + lineage to the dataset | `Get Report Metadata`: pages, visuals, field bindings, filters, textboxes |

## 3. Auth, tenant settings, permissions

- **Scanner:** two tenant switches, under Admin API settings: "Enhance admin APIs responses with detailed metadata" and "…with DAX and mashup expressions" (the second needs the first). Also "Service principals can access read-only admin APIs" for an SP. ([setup](https://learn.microsoft.com/en-us/fabric/admin/metadata-scanning-setup)) The SP app must have **no** Power BI admin-consent API permissions, a common setup error. A delegated token needs `Tenant.Read.All`.
- **getDefinition:** read+write on the model. In practice that means workspace Contributor+ or explicit Write permission. Getting customers to grant a third-party SP **write** access just to read metadata is a real sales objection. The call is blocked for models with an **encrypted sensitivity label**, and the label itself isn't part of the definition.
- **XMLA:** Build permission gives queries only, with metadata hidden. Write gives the full TOM. Service principals can't be RLS role members. If "Block republish and disable package refresh" is on, non-owners are database readers even as workspace Admin ([doc](https://learn.microsoft.com/en-us/fabric/enterprise/powerbi/service-premium-connect-tools)).
- **executeQueries REST** (for sample values or row counts): needs Read+Build and the tenant setting "Dataset Execute Queries REST API". SPs are unsupported on RLS/SSO models.

## 4. Licensing

- Scanner: any license, all workspaces (but sub-artifact metadata is skipped for models >1 GB in **shared** capacity) ([run guide](https://learn.microsoft.com/en-us/fabric/governance/metadata-scanning-run)).
- XMLA / INFO / DMV / sempy / local authoring MCP: Premium P, PPU, Fabric F or Embedded A/EM. Single-user tools on PPU need a PPU license for the identity ([doc](https://learn.microsoft.com/en-us/fabric/enterprise/powerbi/service-premium-connect-tools)). Pro-only tenants have **no** XMLA.
- getDefinition on Pro (shared-capacity) workspaces: **unverified**. It's a Fabric item API, and Fabric item APIs generally work across workspace types, but test this.
- Prep data for AI / Copilot: requires Copilot-enabled (paid Fabric/Premium) capacity. Q&A must be enabled on the model today ([doc](https://learn.microsoft.com/en-us/power-bi/create-reports/copilot-prepare-data-ai)).

## 5. Rate limits

- Scanner `getInfo`: **500 requests/hour, 16 concurrent**. `scanResult`: 500/hour. Poll status every 30–60 s. Use `modifiedSince` (≤30 days) for incremental runs ([getInfo](https://learn.microsoft.com/en-us/rest/api/power-bi/admin/workspace-info-post-workspace-info), [run guide](https://learn.microsoft.com/en-us/fabric/governance/metadata-scanning-run)). At 100 workspaces/call that is about 50k workspaces/hour, which is plenty.
- Fabric getDefinition: returns 429 + `Retry-After`. Published per-API limits are **unverified**, so implement backoff.
- executeQueries: 120 queries/min/user, 100k rows / 1M values / 15 MB per query.
- Authoring MCP DAX tools: 100k rows hard limit.

## 6. Gotchas

1. **Scanner returns nothing for many models.** Models never refreshed/republished after the switches were enabled return names only. DirectQuery-only models need some activity first. Real-time, OLS, live-connection-to-AS and Excel models return `schemaRetrievalError` ([run guide](https://learn.microsoft.com/en-us/fabric/governance/metadata-scanning-run)). Forum reports also mention empty `tables[]` for `PbixInImportMode` and empty relationships ([forum](https://community.fabric.microsoft.com/t5/Power-Query/How-to-access-M-queries-when-Power-BI-Admin-API-returns-empty/td-p/4600032)).
2. **getDefinition long-running-operation handling.** On 202, poll `operations/{id}` until `Succeeded`, then GET `operations/{id}/result` for the payload. Polling the status URL alone returns only status JSON, a common confusion ([forum](https://community.fabric.microsoft.com/t5/Developer/Issue-trying-to-get-Semantic-Model-via-api/m-p/4276928)). The `/result` step comes from the general Fabric LRO pattern and is unverified for this specific API.
3. **Direct Lake models:** a forum answer says getDefinition may return a null definition for some Direct Lake-on-Lakehouse models; the suggested fallback is XMLA (unverified, [forum](https://community.fabric.microsoft.com/t5/Developer/Does-getDefinition-support-DirectLake-semantic-models/m-p/5127943)). Default (auto-generated) Lakehouse/Warehouse semantic models can't be modified via XMLA and are low-value anyway.
4. **Unsupported via XMLA:** live connections to AS or to another workspace's model, push datasets, and Excel models ([doc](https://learn.microsoft.com/en-us/fabric/enterprise/powerbi/service-premium-connect-tools)). Thin reports point to a shared model, so dedupe by model id: many reports, one model.
5. **Q&A retires end of December 2026**, including Q&A setup for synonyms and linguistic relationships. Prep data for AI is the replacement ([blog](https://powerbi.microsoft.com/blog/deprecating-power-bi-qa), [MC1218421](https://mc.merill.net/message/MC1218421)). Expect `linguisticMetadata` synonyms to go stale; prefer the `Copilot/` artifacts going forward.
6. Deploying LSDL/Copilot edits via Git needs a model refresh in the service to sync ([doc](https://learn.microsoft.com/en-us/power-bi/create-reports/copilot-prepare-data-ai)). The service copy can lag behind Git.
7. Calculation groups change measure semantics (time intelligence and so on). Context must explain them, or the agent will write naive DAX.
8. Many objects are hidden helper columns and measures (keys, sort columns, `RowNumber-<guid>`, auto date/time `LocalDateTable_<guid>` tables). Filter `isHidden` / `isPrivate` / `LocalDateTable_*` / `DateTableTemplate_*`.

## 7. What Microsoft does for AI context

- **Prep data for AI** (Desktop + service, preview), stored on the **semantic model** ([doc](https://learn.microsoft.com/en-us/power-bi/create-reports/copilot-prepare-data-ai)):
  - *AI data schema*: a subset of tables, columns and measures Copilot may use.
  - *AI instructions*: free-text business rules and term definitions.
  - *Verified answers*: a visual plus 5–7 trigger phrases and up to 3 filters.
  - *Approved for Copilot*: a flag (formerly "prepped for AI").
  - These are saved in the LSDL and surface in the definition as `Copilot/Instructions/instructions.md`, `Copilot/schema.json`, `Copilot/VerifiedAnswers/`, `Copilot/examplePrompts.json` and `Copilot/settings.json` ([definition format](https://learn.microsoft.com/en-us/rest/api/fabric/articles/item-management/definitions/semantic-model-definition)). Internal JSON schemas of these files are unverified.
- **Fabric data agent**: its DAX generation tool uses schema, metadata (synonyms, min/max of numeric columns, **report visual metadata** such as titles and bindings), Prep-for-AI config and chat history. It **ignores agent-level instructions** for DAX and supports no data-source instructions for semantic models. It has an "advanced DAX generation" (preview) mode with multi-step reasoning and instance-value indexing (needs Q&A enabled today) ([best practices](https://learn.microsoft.com/en-us/fabric/data-science/semantic-model-best-practices)). Microsoft's pitfalls list (helper measures, duplicate measures, cryptic names, ambiguous date columns, implicit measures) maps directly onto our normalizer's filtering rules. A "≤25 tables works best" and "≤5 sources" guidance came from a secondary summary (unverified).
- **MCP servers** ([overview](https://learn.microsoft.com/en-us/power-bi/developer/mcp/mcp-servers-overview), updated 2026-09):
  - *Power BI Authoring MCP*: local is GA (npm `@microsoft/powerbi-modeling-mcp`, Windows only, needs XMLA read-write); hosted is in preview.
  - *Power BI Consumption MCP* (remote, preview) has tools Execute Query, Get Semantic Model Schema, Get Report Metadata and Generate Query (Generate Query uses the Copilot engine and needs a Copilot license). Microsoft notes "Models with hundreds of tables or thousands of columns might result in large schema payloads" ([doc](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-get-started)).
  - *Fabric IQ MCP* (`fabriciq.svc.cloud.microsoft/v1/mcp/FabricIQ`) is now Microsoft's preferred consumption endpoint for M365 Copilot, Copilot Studio, Foundry and custom agents.
  - **Competitive implication:** Microsoft already gives agents a live schema tool plus curated AI metadata. Our differentiation has to be compactness, cross-platform normalization, offline/Git operation, and quality (deduped, described, ranked). Raw schema access alone is not enough.

## 8. Size and token cost

- Each TMDL column typically carries `dataType`, `lineageTag` (GUID), `summarizeBy`, `sourceColumn`, often `formatString`, and annotations such as `SummarizationSetBy` and `PBI_FormatHint`. That is about 40–80 tokens per column. A measure is about 50–300 tokens (DAX bodies run long; calc-heavy finance models have multi-hundred-line measures). Partitions carry full M queries. *These are my own estimates from the format, not measured.*
- Typical enterprise model (estimate): 30–150 tables, 500–3,000 columns, 300–2,000+ measures. Raw TMDL comes to roughly **100k–500k tokens**. Large "golden" models with thousands of measures can exceed 1M tokens (unverified, no published benchmark found). Microsoft's own docs warn about large schema payloads for MCP and recommend AI data schemas to shrink scope.
- **Noise sources:** GUID lineage tags, annotations, diagram layout, M partition code, hidden key and sort columns, auto date/time tables, helper and formatting measures, calc-group plumbing, duplicate near-synonym measures, and RLS member lists. A compact context keeps visible business tables, columns (name, type, description, sample/cardinality), measures (name, description, format, **short** DAX or dependency summary), relationships, hierarchies, calc-group items, synonyms and AI instructions. Expect a 10–30x reduction (estimate).

## 9. Recommended extraction strategy

1. **Discovery (tenant-wide):** Scanner API with a service principal. Inventory workspaces, models, reports and lineage, plus endorsement (Certified/Promoted is a good relevance signal) and sensitivity labels. Use incremental runs via `modifiedSince`. Scanner payloads also serve as a **degraded fallback context** when nothing else is permitted (tables, columns, measures with DAX, RLS).
2. **Primary (per model):** Fabric `getDefinition?format=TMDL`, handling the long-running operation and 429s. Parse TMDL with Microsoft's `TmdlSerializer` (.NET) or a custom parser; TMDL is indentation-based, so a Python/TS parser is feasible, and alternatively request `format=TMSL` and parse plain JSON. Ingest `Copilot/*` as first-class business context.
3. **Fallback A (no write permission, Premium/Fabric capacity):** XMLA with Write, or INFO functions via ADOMD. Without Write there is **no** read-only metadata path beyond the Scanner, so this does not help Build-only users.
4. **Fallback B (no API access):** the customer points us at their PBIP/TMDL Git repo (Fabric Git integration). Zero-permission and diffable, and also the best path for change detection.
5. **Optional enrichment:** report PBIR via Report getDefinition (which visuals and fields are actually used, giving measure popularity and visual titles). Use `executeQueries` for distinct values and cardinality of low-cardinality dimensions (Read+Build is enough).

## 10. Raw shapes (minimal)

TMDL (`definition/tables/Sales.tmdl`), per the [TMDL spec](https://learn.microsoft.com/en-us/analysis-services/tmdl/tmdl-overview):

```tmdl
/// Fact table of invoiced order lines
table Sales
	lineageTag: e9374b9a-faee-4f9e-b2e7-d9aafb9d6a91

	/// Net revenue after discounts, in USD
	measure 'Sales Amount' = SUMX('Sales', 'Sales'[Quantity] * 'Sales'[Net Price])
		formatString: $ #,##0
		displayFolder: Revenue

	column 'Product Key'
		dataType: int64
		isHidden
		sourceColumn: ProductKey
		summarizeBy: none

	partition 'Sales-Partition' = m
		mode: import
		source = let Source = Sql.Database(Server, Database) ... in Source
```

```tmdl
relationship cdb6e6a9-c9d1-42b9-b9e0-484a1bc7e123
	fromColumn: Sales.'Product Key'
	toColumn: Product.'Product Key'

role Role_Store1
	modelPermission: read
	tablePermission Store = 'Store'[Store Code] IN {1,10,20,30}
```

Scanner `scanResult` dataset fragment ([doc example](https://learn.microsoft.com/en-us/rest/api/power-bi/admin/workspace-info-get-scan-result)):

```json
{ "id": "e7e8a355-...", "name": "ExportB", "targetStorageMode": "Abf",
  "endorsementDetails": { "endorsement": "Certified" },
  "tables": [{ "name": "DW_Revenues", "description": "My table", "isHidden": false,
    "columns": [{ "name": "RowNumber-2662979B-...", "dataType": "Int64", "isHidden": true }],
    "measures": [{ "name": "MyMeasure", "description": "My measure",
      "expression": "CALCULATE(SELECTEDVALUE(...)*10)", "isHidden": false }],
    "source": [{ "expression": "let\n Source = Revenues ... in Source" }] }],
  "relationships": [],
  "roles": [{ "name": "Teams", "modelPermission": "Read",
    "tablePermissions": [{ "name": "DW_Revenues", "filterExpression": "[InTeams] = \"True\"" }] }] }
```

getDefinition response: `{"definition":{"parts":[{"path":"definition/model.tmdl","payload":"<base64>","payloadType":"InlineBase64"}, ...]}}`.

## 11. Viability risks

- **Permission asymmetry:** full fidelity needs Write per model (getDefinition or XMLA), or a Git repo. Read-only service principals get only the lossy Scanner view. Many enterprises will hesitate to grant write access.
- **Pro-only tenants** have no XMLA. Whether getDefinition works for them is unverified and is the key test to run.
- **Microsoft is moving fast into the same space** (Prep data for AI, Fabric IQ MCP, data agent). Our value has to come from cross-BI normalization and compact, curated output.
- Q&A/linguistic-schema retirement (Dec 2026) changes where synonyms live. Track `Copilot/` file formats, which are not formally documented.
