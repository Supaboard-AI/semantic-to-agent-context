# Open questions: answers (plan 1)

Answers to the spikes in [task-manager.md § 1](../task-manager.md#1-spikes-and-open-questions). Research date: 2026-10-13.

- Power BI answers come from Microsoft docs and the public `microsoft/json-schemas` repo, checked against our fixtures.
- Supaboard answers come from reading `development/backend` at commit `9fd53a4` (2026-10-13), read-only. Paths below are relative to that repo.
- Claims that couldn't be confirmed are marked *unverified*.

| # | Question | Answer | Feeds |
|---|---|---|---|
| 1 | Does Fabric `getDefinition` work on Pro-only tenants? | **Probably yes, unconfirmed.** No capacity requirement is documented, but it needs **write** permission on the model | Plan 5 |
| 2 | Can MongoDB-backed results become live Supaboard widgets? | **Partially.** Not through the default `query_mongo` tool; yes through `query_python` | Plan 9 |
| 3 | How stable is Supaboard's REST API, and can we pin a version? | **No versioning.** Routes are stable in practice and swagger is complete. Pin a commit and probe swagger at runtime | Plan 8 |
| 4 | Format of the Power BI `Copilot/` folder | Markdown instructions, `schema.json` with synonyms, example prompts, settings, verified answers (PBIR) | Plan 5 |
| 5 | Format of the Power BI report definition | Two formats: PBIR (GA, default) and PBIR-Legacy `report.json`. **Both fixtures are legacy** | Plans 5, 9 |
| 6 | File the Supaboard-side asks | Drafted in [../supaboard-asks.md](../supaboard-asks.md), ready to file | Plan 8 |

---

## 1. Fabric `getDefinition` on Pro-only tenants

**Answer:** neither the Semantic Model nor the Report "Get Definition" API documents a capacity or license requirement, but no source says Pro (shared) workspaces are supported either. *Unverified* until we call it on a Pro-only tenant.

- **Permissions:** the caller needs **read and write** permission on the item. Read alone is not enough. In practice that means workspace Contributor or higher, or Write permission on the item (inference).
  - Delegated scopes: `SemanticModel.ReadWrite.All` or `Item.ReadWrite.All`. For reports: `Report.ReadWrite.All` or `Item.ReadWrite.All`.
- **Identities:** user, service principal and managed identity are all supported. For a service principal, the tenant setting "Service principals can call Fabric public APIs" must be on (it is on by default for new tenants), and the principal must be in an allowed security group. No XMLA setting is needed.
- **Long-running operation:** the call returns 200 with the definition inline, or 202 with `Location`, `x-ms-operation-id` and `Retry-After`. Poll until the operation reports `Succeeded`, then GET `/v1/operations/{id}/result`. A 429 also carries `Retry-After`. Parts come back as `InlineBase64`.
- **Restrictions:**
  - Blocked for models with an encrypted sensitivity label.
  - Unsupported items return `OperationNotSupportedForItem`.
  - Probably fails for push datasets, live connections to Analysis Services and v1 models, which Git integration also excludes (*unverified* for getDefinition itself).
  - A community thread reports a null definition for some Direct Lake models (*unverified*).
  - A model doesn't have to come from PBIP: any service model is serialized to TMDL (the default) or TMSL.
- **Report definition:** "the report format matches how it is stored in the service": PBIR or PBIR-Legacy.

**Fallbacks:**

| Fallback | Needs | Gives | Loses |
|---|---|---|---|
| Admin Scanner API (`getInfo?datasetSchema=true&datasetExpressions=true`) | Fabric admin or SP with `Tenant.Read.All`; metadata-scanning tenant settings; 500 requests/hour; works on non-Premium workspaces | Tables, columns (type, format, hidden, data category), measures with DAX, descriptions, M source expressions, RLS role filters, report format | Column descriptions, calculated-column DAX, display folders, hierarchies, reliable relationships, synonyms, perspectives, OLS, calculation groups, `Copilot/`, **all visuals** |
| XMLA / TOM | Premium, PPU or Fabric capacity | – | **Not available on Pro.** Also out per ADR-7 |
| Export PBIX | Contributor | PBIX with layout and data model | Blocked for incremental refresh, Direct Lake, large models and others; reading the model inside a PBIX needs an ABF parser. Not planned |

**Implications for plan 5:**
- Call `getDefinition?format=TMDL` first and support 202 polling.
- On 401 or 403, fall back to the Scanner API only if admin credentials are configured.
- On `OperationNotSupportedForItem`, a label block or a null definition, record a coverage gap for that item.
- Record in the output which path produced each model, and list what the scanner path loses as coverage gaps.
- **Least privilege conflict:** our tool is read-only, but this API demands write permission. Document it in the driver's setup guide, recommending a dedicated principal with Contributor on only the workspaces in scope.
- Confirm on a real Pro-only tenant (new task).

Sources:
- [Get Semantic Model Definition](https://learn.microsoft.com/en-us/rest/api/fabric/semanticmodel/items/get-semantic-model-definition)
- [Get Report Definition](https://learn.microsoft.com/en-us/rest/api/fabric/report/items/get-report-definition)
- [Item management overview](https://learn.microsoft.com/en-us/rest/api/fabric/articles/item-management/item-management-overview)
- [Developer tenant settings](https://learn.microsoft.com/en-us/fabric/admin/service-admin-portal-developer)
- [Scanner API getInfo](https://learn.microsoft.com/en-us/rest/api/power-bi/admin/workspace-info-post-workspace-info)
- [Scanner scan result](https://learn.microsoft.com/en-us/rest/api/power-bi/admin/workspace-info-get-scan-result)
- [Metadata scanning overview](https://learn.microsoft.com/en-us/fabric/governance/metadata-scanning-overview)
- [XMLA endpoint](https://learn.microsoft.com/en-us/fabric/enterprise/powerbi/service-premium-connect-tools)
- [Export report](https://learn.microsoft.com/en-us/rest/api/power-bi/reports/export-report-in-group)
- [Git integration limitations](https://learn.microsoft.com/en-us/fabric/cicd/git-integration/intro-to-git-integration)
- [Community thread: Direct Lake getDefinition](https://community.fabric.microsoft.com/t5/Developer/Does-getDefinition-support-DirectLake-semantic-models/m-p/5127943)

## 2. MongoDB results as live Supaboard widgets

> **Update 2026-10-23:** Supaboard `3a545ff9` (2026-10-15) applied the fix below, plus the `$match` filter follow-up. `query_mongo` results now become live widgets, and dashboard filters reach them. The rest of this section describes the 2026-10-13 state.

**Answer: partially.** Supaboard can store and refresh a Mongo widget live. Whether the agent can create one depends on the tool that produced the result:

| Path | Live widget? | Why |
|---|---|---|
| General harness (the default): `query_mongo` → `add_widget` | **No** | `query_mongo` passes the pipeline as an array. `Query.QueryString()` returns `""` for non-strings (`src/data_connector/dtos/data.go:388-392`), so the stored provenance query is empty (`src/centralised-ai/general_queries.go:401`). `add_widget` then fails with "only SQL or Python query results can become live widgets" (`src/centralised-ai/general_dashboard_widgets.go:36-38`) |
| General harness: `query_python` with `conn.run(resource, [pipeline], table=…)` | **Yes** | Stored as a Python snippet and re-run through the pyrunner sidecar (`general_dashboard_widgets.go:355-358`, `src/resource/snippet.go`) |
| Legacy runtime: `query_artifact_mongo` → `create_dashboard` | **Yes** | The pipeline is stored as JSON text (`src/centralised-ai/artifact_mongo.go:106-107`), and the Mongo connector parses string pipelines on refresh |

- **Every path:** dashboard filter controls are **not** applied to native Mongo pipelines (`filterableQuery` returns false for Mongo, `src/resource/snippet.go:455-458`).
- **Refresh:** if a live query fails, the widget silently falls back to its stored snapshot of up to 500 rows (`src/dashboards/widgets_data.go:202-205`).
- **Smallest Supaboard fix:** in `executeGeneralQuery`, when the query isn't a string, store its `json.Marshal` form as the provenance query, as `artifact_mongo.go:107` already does. The store, refresh and render paths already handle string pipelines. Supporting dashboard filters on Mongo widgets (`$match` injection) is a separate change. Filed as ask 6.

**Implications for plan 9:** until the fix ships, a dashboard prompt for a Mongo-bound visual must tell Supaboard's AI to build the widget with `query_python` and `conn.run(...)`. It must also list dashboard filters on that page as a manual step, because they won't reach the pipeline.

## 3. Supaboard REST API stability

**Answer:** nothing is versioned, but the routes the loader needs are additive-only in practice, and swagger matches the router exactly. Pin a tested backend commit and check the routes at runtime.

- **Versioning:** there is no path prefix and no version header. Swagger's `@version Beta 0.4` (`main.go:94`) hasn't changed since the first commit, despite 874 commits in the last 90 days. `/healthcheck` returns a hardcoded version.
- **Swagger:** generated by `swag init` from annotations and served at `/docs/doc.json`. It matches the router: 548 `@Router` annotations and 548 swagger operations. Last changed on 2026-10-12, in the same commit as the routers.
- **Churn since 2026-07-15:** the agents router, DTOs and schemas changed in 30 commits, auth in 5, and dashboards in 17. All route changes were additive. One earlier breaking change: the `table_config` table shape moved to `{content}` around 2026-05, with old documents converted on read.
- **Endpoints the loader needs** (all present in both the router and swagger):

  | Purpose | Endpoint |
  |---|---|
  | API key → JWT | `POST /auth/api-keys/token` `{api_key}` |
  | Overview, domain, rules, `table_config`, verified queries | `PUT /agents/update/agent?uniquelink=` (`UpdateAgentDTO`) |
  | Knowledge docs | `POST /agents/dump/knowledge?uniquelink=` (multipart `file`, 10 MB) |
  | Skills | `POST /agents/skills/import/{agent_ul}` `{name, description, body, trigger, source_url, references[]}` |
  | Evals | `POST /agents/evals/create` `{agent_ul, resource_ul, prompt, expected_query}` |
  | Read back the agent | `GET /agents/get/agent?uniquelink=` |
  | Read back dashboards | `GET /dashboards/{dashboard}`, `GET /dashboards/{dashboard}/widgets/all` |

  Authenticated calls send `Authorization: Bearer <jwt>` and `x-namespace-ul`.
- **Idempotency:**
  - There are no ETags, no upsert, and no external IDs.
  - `PUT /agents/update/agent` **replaces whole arrays** (rules, `table_config`, verified queries), so the loader must read, merge and write. A concurrent UI edit can be lost.
  - Verified queries and evals have no ID or tag field.
  - Knowledge upserts by file name.
  - Skills aren't deduplicated by name, so a naive re-run creates duplicates. They do keep `source_url` and `created_by`.
- **API key permissions:** exchanging a key creates a full session for the key's creator (`src/auth/api_keys.go:158-168`). It has no scopes and isn't bound to the key's namespace. Only admins and owners can create keys, so a key effectively has admin rights. Session limits can make the exchange fail. Service accounts with an `editor` role exist (`POST /roles/service-account`).

**Implications for plan 8:**
- The loader records the tested Supaboard commit in a compatibility table.
- At startup, it fetches `/docs/doc.json` and checks that every operation and DTO field it uses exists. If any are missing, it stops before writing anything.
- It reads, merges and writes agent arrays, and marks what it owns:
  - a dedicated **editor service account** as the loader identity;
  - a `source_url` scheme for skills, e.g. `s2ac://<build-id>/<skill>`;
  - a title marker for rules and verified queries;
  - a filename prefix for knowledge docs.
- It deletes only records carrying its markers.
- Asks 7–8 request a version or capability endpoint and scoped API keys.

## 4. Power BI `Copilot/` folder

**Answer:** `<Name>.SemanticModel/Copilot/` appears in PBIP and in the Fabric semantic model definition. Neither fixture has one, so we need a sample (new task).

```
Copilot/
  Instructions/instructions.md      AI instructions, plain markdown (guidance: ≤ 10,000 characters)
  Instructions/version.json
  VerifiedAnswers/definitions/…     verified answers in PBIR format (inner shape unverified)
  VerifiedAnswers/version.json
  schema.json                       AI data schema ("prep data for AI")
  examplePrompts.json               {"prompts": ["…"]}, each ≤ 500 characters
  settings.json                     {"indexingEnabled": true}
  version.json
```

- **`schema.json`** (public schema at `microsoft/json-schemas` `fabric/item/semanticModel/copilot/schema/1.0.0`):
  - `tables[]` contain `columns[]`, `measures[]` and `hierarchies[]` (with `levels[]`).
  - Each object has `name`, `visibility` (`Auto|Visible|Hidden`) and `synonyms[]`. Columns also have `index` (`Default|All|None`).
- **Linguistic schema:** `cultures/<culture>.tmdl` holds `linguisticMetadata =` followed by JSON (`Version`, `Language`, `Entities{<key>: {Definition.Binding.ConceptualEntity|ConceptualProperty, Terms[{<term>: {State, Type, Weight}}]}}`). The sales fixture has one.
  - Only `State: Authored` and `Generated` are real synonyms. `Suggested` terms come from a thesaurus (e.g. "almanac" for Calendar) and should be dropped.

**Implications for plan 5:**
- Read synonyms and visibility from `Copilot/schema.json`, falling back to the culture's `linguisticMetadata`.
- Copy `instructions.md` into the model's `ai_context`. Map example prompts to eval or benchmark seeds.
- Keep verified answers as opaque content until a sample confirms their shape, and report them as a coverage gap.
- The Scanner API path returns none of this; record that as a gap.

Sources:
- [Semantic model definition](https://learn.microsoft.com/en-us/rest/api/fabric/articles/item-management/definitions/semantic-model-definition)
- [microsoft/json-schemas semanticModel](https://github.com/microsoft/json-schemas/tree/main/fabric/item/semanticModel)
- [PBIP semantic model folder](https://learn.microsoft.com/en-us/power-bi/developer/projects/projects-dataset)
- [Tabular Editor: AI instructions](https://tabulareditor.com/blog/how-to-write-good-ai-instructions-for-a-semantic-model)

## 5. Power BI report definition (PBIR and PBIR-Legacy)

**Answer:** PBIR is GA and the default format. Fabric Git and the REST APIs export it, and saving a legacy report in a current Desktop converts it. Legacy reports remain until they are next edited, and **both of our fixtures are PBIR-Legacy**. The driver needs both parsers.

**Detecting the format:**
- `definition/` folder present → PBIR.
- `report.json` at the report root → PBIR-Legacy.
- `definition.pbir` version 1.0 is always legacy. Version 4.0 and above allow either, so the version alone doesn't decide.
- From the API: the part paths in `getDefinition`, or the scanner's `format` field.

**PBIR-Legacy (`report.json`, undocumented, "doesn't support external editing"):**
- `sections[]` (pages) carry `displayName, ordinal, width, height, filters` (a string), plus `visualContainers[]` `{x, y, z, width, height, filters (string), config (string)}`.
- `config` is a JSON string. `singleVisual` inside it holds:
  - `visualType`;
  - `projections{Role: [{queryRef}]}`;
  - `prototypeQuery{From[{Name, Entity}], Select[Column|Measure|Aggregation {Expression.SourceRef.Source → alias, Property}, Name]}`;
  - the title in `vcObjects.title[].properties.text.expr.Literal.Value`.
- Slicers are `visualType: "slicer"`.

**PBIR (folder, public JSON schemas):**
- `definition/report.json` (report filters, theme)
- `reportExtensions.json` (report-level measures)
- `pages/pages.json` (page order)
- `pages/<id>/page.json` (`displayName, width, height, filterConfig`)
- `pages/<id>/visuals/<id>/visual.json`:
  - `position{x, y, z, width, height}`
  - `visual.visualType`
  - `visual.query.queryState.<Role>.projections[].field{Column|Measure|Aggregation {Expression.SourceRef.Entity, Property}}`. The entity is named directly, with no alias.
  - `visual.query.sortDefinition`
  - `filterConfig.filters[]`
- `bookmarks/`.

**Implications for plans 5 and 9:**
- Normalize both formats to the same visual spec: role → `{entity, property, kind: column|measure|aggregation}`, plus position, title and filters.
- For legacy files, resolve `Source` aliases through `From[]`.
- Report as coverage gaps: custom visuals, visual calculations, report-level measures (`reportExtensions.json`) and bookmarks.
- Filter and slicer state can hold literal data values. Treat them as possibly sensitive and keep them out of output unless they are part of a filter definition.
- Add a PBIR-format fixture (new task).

Sources:
- [PBIP report folder](https://learn.microsoft.com/en-us/power-bi/developer/projects/projects-report)
- [Report definition](https://learn.microsoft.com/en-us/rest/api/fabric/articles/item-management/definitions/report-definition)
- [microsoft/json-schemas report](https://github.com/microsoft/json-schemas/tree/main/fabric/item/report)
