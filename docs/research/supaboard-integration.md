# Supaboard integration and migration: design validation

**Date:** 2026-10-13
**Question:** Does the semantic-to-agent-context design ([architecture.md](../architecture.md), ADR-1 to ADR-8) fit how Supaboard's AI actually works? What would it take for the tool to power **Power BI / Tableau / Metabase / Looker → Supaboard migration**?

**Conventions**
- `SB/` means `/Users/ani/Projects/fyipen-projects/supaboard/`. Citations use `path:line`.
- **[Fact]** is verified in code or docs at the cited location.
- **[Inference]** is my reading or recommendation, not stated in the source.
- Nothing in `SB/` was modified, built or run.

---

## 0. Summary

1. **Which Supaboard is current.**
   - The live backend is **Go**: `SB/development/backend`, repo `Supaboard-AI/go-supaboard-backend`, last commit 2026-10-13.
   - The live frontend is a **Bun/TypeScript** monorepo: `SB/development/frontend`, last commit 2026-10-12.
   - Six backend sidecars run on `oven/bun`, including the memory/knowledge service mem1.
   - The Python backend `SB/supaboard-backend` stopped on 2026-05-04, after a planned Python→Go port. It is legacy. The brief's assumption of a "Python backend" is out of date.
2. **How agents get context.** Supaboard has **no semantic layer and no metric store**. A Supaboard "Agent" is a Mongo document holding:
   - free-text `overview`;
   - `master_ruleset` (title/description rules);
   - `table_config` (one markdown blob per resource/database/table);
   - `verified_queries` (title, description, raw SQL);
   - a vector-store knowledge base (mem1: Voyage embeddings and BM25 on Atlas);
   - memories, skills (`SKILL.md`-style) and evals (prompt plus expected SQL).

   The analyst's pinned system prompt carries:
   - the overview;
   - **table names only**;
   - **every verified query in full**;
   - the full ruleset.

   Knowledge is pulled on demand with `get_knowledge`. Column schemas are sampled from the live database.
3. **Query targets.** Agents write SQL per source dialect (Postgres, MySQL, MSSQL, Oracle, Snowflake, BigQuery, Redshift, Databricks, ClickHouse, DuckDB/MotherDuck), MongoDB aggregation pipelines, and sandboxed Python for cross-source joins. They execute against **live customer sources**. This confirms ADR-8 (consuming agents generate queries at runtime).

   It also **raises the bar on field bindings**. The IR is only actionable in Supaboard if each logical field resolves to a `(resource_ul, database, table, column)` that Supaboard is connected to.
4. **Best integration point.** A **structured Supaboard exporter** (canonical JSON → Supaboard agent bundle), applied by a small loader through Supaboard's internal REST API (API key → JWT). The markdown tree is not enough on its own:
   - the stores are typed (rules, table docs, verified SQL, knowledge, skills, evals), and each has a different token cost and retrieval path;
   - several of our files only work if they land in the right store.

   Supaboard's own MCP server (`supaboard_teach_agent`) is a viable secondary path, but it cannot write table docs or verified queries.
5. **Migration gaps** (beyond context). Supaboard has:
   - a dashboard/widget model we can target (widget = native query + table mapping + chart config, 38 chart types, filter fields);
   - data sources (connection string plus subtype);
   - saved queries with typed variables;
   - workspace-level denied tables/columns.

   It has **no BI import of any kind**, and **attribute-based RLS is not shipped**. Our design ignores reports and visuals, connection mapping, and RLS mapping, and all three are needed for migration.

---

## 1. Sources examined and how current they are

| Directory | Last commit | Status | Notes |
|---|---|---|---|
| `SB/development/backend` | 2026-10-13 | **Current** (Go 1.26, chi, Mongo) | Source of truth for agents, analyst ("general harness"), dashboards, connectors |
| `SB/development/backend/services/*` | (same repo) | Current | Bun: mem1, make-ppt, datasite-server, chart-render, formula, databook-collab. Python: pyrunner, schema-sandbox |
| `SB/development/frontend` | 2026-10-12 | Current (Bun/TS monorepo, `Supaboard-AI/supaboard-frontend`) | No BI import UI found |
| `SB/docs` (Mintlify) | 2026-10-12 | Current | `api-reference/openapi.json` is the Mintlify "Plant Store" placeholder, so there is **no public API doc** |
| `SB/supaboard-development-briefs` | 2026-09-22 | Current (process) | Databook brief only; nothing on semantic layers or migration |
| `SB/ask-analyst-smart/docs` | no git; files dated 2026-09 | Design history for the analyst harness | Not needed beyond the backend docs |
| `SB/supaboard-on-prem` | 2026-08-26 | Current-ish | Same connectors; BYO model keys (`SB/development/backend/docs/cloud-vs-on-prem.md:19-23`) |
| `SB/supaboard-backend` (Python) | 2026-05-04 | **Legacy** | Superseded by the Go port (`SB/development/backend/docs/superpowers/plans/2026-04-25-python-to-go-migration.md`). Contains `token.json` and `.env`-style files (not opened) |
| `SB/supaboard-frontend-mono` | 2026-05-04 | **Legacy** | Superseded by `development/frontend` |
| `SB/supaboard-test-runner` | 2026-04-02 | Stale | Not inspected in depth |
| `SB/palki` | 2026-05-12 | Separate product (Python ETL to Postgres) | Possible data-movement path for Import-mode data; not integrated with agents |
| `SB/supaboard-content/migration` | 2026-09-22 | Irrelevant | **Blog** URL migration, not BI migration |
| `SB/experiments/*` | 2025 to 2026-05 | Stale scratch | `metabase/` is a clone of Metabase OSS. `mongodb/` and `create-relations/` are throwaway scripts that **contain hardcoded credentials** (not reproduced here) |

Credential-bearing files exist: `SB/supaboard-backend/token.json`, the `SB/development/backend/{dev,prod,stage}.env` files and `.env/`, and the two experiment scripts above. None were opened except where noted, and no values are reproduced here.

---

## 2. Q1: How do Supaboard's agents get context today?

### 2.1 Which agents exist [Fact]
- **Data agents** ("Agents" in the UI). A configurable profile per subject area. Every workspace has a default agent, "Stella" (`SB/docs/agents/overview.mdx`, "The default agent"). The model is `AgentSchema` (`SB/development/backend/src/agents/schemas.go:330-355`).
- **The Analyst** (chat). It now runs the **general harness**: one central model with 165 tools and 25 built-in skills. It "authors each query/file/node itself" (`SB/development/backend/docs/general-harness.md:3-5`), and it is the default for new turns (`general-harness.md:59`). It runs with a selected data agent's context.
- **The tuning assistant** ("Tune with AI"). It edits agent configuration with `agent_*` tools (`SB/development/backend/docs/general-harness-tools.md:115-156`).
- **External models through Supaboard's MCP server.** Tools include `supaboard_get_agent` and `supaboard_teach_agent` (`SB/development/backend/src/outbound-connectors/mcp/tool_agent_edit.go:15-52`).
- Automations, datasites, dashboards and Q&A, all driven by the same central model and skills.

### 2.2 What an agent holds [Fact]
`AgentSchema` (`src/agents/schemas.go:330-355`):

| Field | Shape | Meaning |
|---|---|---|
| `dbscope` | `[{namespace, resource, database, table?}]` (`schemas.go:210-216`) | Data scope: which connections and tables it may query |
| `overview` | free text | "The single most impactful thing you can write" (`SB/docs/agents/overview.mdx:127-138`) |
| `domain` | `[]string` | Domain tags |
| `master_ruleset` | `[{title, description}]` (`schemas.go:218-222`) | Hard rules; can be imported from `.md/.pdf/.json/...` files, with an LLM extracting them (`overview.mdx:219`) |
| `table_config` | `resource → database → [{table_name, content(markdown)}]` (`schemas.go:262-315`) | Per-table business context. Default sections: Table Summary, Granularity, Gotchas, Usecases (`src/agents/table_config.go:127-140`; `overview.mdx:226-247`) |
| `verified_queries` | `[{title, description, query(SQL), opener?}]` (`schemas.go:234-240`) | Curated SQL; thumbs-up answers are auto-promoted (`overview.mdx:250-270`) |
| `knowledge` | `[KnowledgeFile]` (`schemas.go:248-260`) | Uploaded files, chunked into mem1 |
| `access_users`, `data_access`, `self_improvement` | | Who may use it, and its behavior flags |
| Skills (separate collection) | `{name, description, body, checklist, boundaries, resources[], trigger}` (`schemas.go:109-133`) | `SKILL.md`-style procedures |
| Evals (separate) | `{prompt, expected_query(SQL), resource_ul}` (`schemas.go:30-50`) | Graded by an AI judge; pass ≥ 70 (`schemas.go:22`) |
| Memories (mem1) | one-line statements with strength | Learned from conversations |

Column-level schema is **not** authored. It is sampled from the live source into `Resource.database.data_schema` as JSON-schema-like `{type, enum, format}` (`src/resource/schemas.go:81-95`; `src/data_connector/schema_gen/schema_gen.go:31,115`). **There is no place for column descriptions** other than the table's markdown.

**There is no semantic layer, metric store or dimension catalog.**
- A search for metric, dimension or measure structs finds only KPI-card display specs and telemetry (`src/data_connector/dtos/kpi_card.go:89`, `src/resource/metrics.go:12`).
- No code references Power BI, Tableau, LookML, DAX or a "semantic layer", except a capability statement that the AI "Cannot produce a live BI workbook (Power BI, Tableau, Looker)" (`src/agents/skill_capabilities.go:24`).
- The public site supaboard.ai doesn't mention a semantic layer, metrics layer or BI import either (fetched 2026-10-13). [Fact]
- The docs say Self-Improvement "creates new metrics and dimensions" (`overview.mdx:146-148`), but I found no metric entity in code. **[Inference]** it writes table docs, memories and verified queries.

### 2.3 What reaches the model at question time [Fact]
1. **Pinned system prompt.**
   - `buildGeneralIdentity` inserts "Current authorized agent data context and rules: %s" with `DBContext` (`src/centralised-ai/general_persona.go:20-29`).
   - `DBContext` = `## Overview` + `## Table Names` (**names only**) + `## Verified Queries` (**every query, full SQL, uncapped**) + master ruleset (`src/search/agent_context.go:130-194`, loaded at `src/centralised-ai/rag.go:131,170,311`).
   - The v3 runtime caps verified queries at 10 (`src/centralised-ai/v3_runtime.go:145-152`). The general harness does not.
   - The skills catalog (name + description) is also pinned. Bodies load on demand with `read_skill` (`src/search/tools_skill.go:33-71`).
2. **Knowledge (RAG).** If the agent has knowledge files, the prompt tells the model to call `get_knowledge` with the question's key terms (`general_persona.go:14-19`).
   - mem1 stores "chunked SQL patterns, metric formulas, table structure documents" (`SB/development/backend/services/mem1-sidecar/README.md:50`) and runs hybrid vector + BM25 retrieval (`README.md:133-157`).
   - **Chunking and contextualisation are done by an LLM** (`README.md:82`).
   - Knowledge is scoped per agent (`src/superbode/knowledge.go:55,103`).
3. **Schemas on demand.**
   - `get_schemas` returns the sampled column schema with denied columns pruned. It also returns a `sources` descriptor with `sql_dialect` / `query_language` (`src/centralised-ai/general_queries.go:497-533,607-619`).
   - If a verified query reads that table, it also returns `verified_logic` (`general_queries.go:524-528`; `src/centralised-ai/verified_logic.go:70-100`). That code also parses the verified query's predicates so they can be compared with the model's SQL.
4. **Per-table markdown (`table_config.content`) is *not* sent automatically in the general harness.**
   - It isn't in `DBContext` (only names) and isn't in `get_schemas`.
   - It is reachable only through the deferred tool `agent_get_table_config` (`general-harness-tools.md:136`).
   - **[Inference]** today the Tables tab mostly benefits the evaluator and tuning flows, not answers. Supaboard should fix this, and it matters for where we put entity docs (§4).
5. **Memories and user preferences** are fetched per turn (`src/centralised-ai/services.go:293`).
6. **Size.**
   - The v3 runtimes compact working context at about 48,000 tokens, but **never compact the pinned prompt** (`src/centralised-ai/v3_context.go:203-209`; `docs/schema-core.md:79-94`).
   - **[Inference]** everything in rules and verified queries is a permanent per-turn cost, so a migration that dumps hundreds of measures there would degrade every answer. Supaboard's own MCP text says this explicitly: rules are "injected verbatim into EVERY prompt … a permanent token cost" (`tool_agent_edit.go:895-897`).

### 2.4 Format summary
- Everything is **markdown or plain strings inside Mongo documents**, plus raw SQL strings.
- Structure is shallow: title/description pairs and per-table markdown.
- There is no machine-readable metric definition.
- **[Inference]** our IR, field bindings and `ir-spec.md` would be **new information to Supaboard**. Today it can only receive them as prose (knowledge or skills) or as SQL (verified queries).

---

## 3. Q2: Query targets

**[Fact]**
- Registered connectors: `postgres` (plus aliases such as `csv_post`), `mysql`, `mssql`, `oracle`, `snowflake`, `bigquery`, `redshift`, `databricks`, `clickhouse`, `duckdb`/`motherduck`, `mongodb` (`src/data_connector/*/register.go`). The public site also lists Supabase and 22 MCP apps.
- Query language per source:
  - SQL in the source dialect, with the dialect given to the model by `sql_dialect` (`general_queries.go:607-619`);
  - Mongo aggregation pipelines (`query_mongo`), read-only, restricted to bounded stages;
  - sandboxed Python `async def snippet(conn)` for cross-source joins (`src/centralised-ai/skills/querying-data/SKILL.md:3,7`).
- Queries are read-only and validated; DDL/DML is rejected (`cloud-vs-on-prem.md:20`). Queries run **live against customer sources**: "Nothing is synced or copied ahead of time" (supaboard.ai).
- The model writes every query itself and must not delegate to another query-writing AI (`querying-data/SKILL.md:7`; `general-harness.md:3`).
- Dashboard widgets need a non-empty provenance query: "only SQL or Python query results can become live widgets" (`src/centralised-ai/general_dashboard_widgets.go:37-38`). **[Inference]** Mongo-backed widgets may need the Python path. I didn't verify this further.

**Does this confirm ADR-8?** Yes.
- Supaboard's architecture is "the central model authors the query at runtime, against a live source, in its dialect".
- Its guardrails (verified-logic predicate comparison, an evidence validator, a checker for non-additive measures, `general-harness.md:32-34`) all assume this.
- A build-time SQL renderer would duplicate what Supaboard already does. ADR-8 also explicitly rules out deriving our own query.

**Two corrections.**
1. **Native queries become first-class here.**
   - Supaboard's strongest grounding object is a *verified SQL query*. It is pinned, matched to questions (`src/search/verified_base.go:44`), and its predicates are enforced (`verified_logic.go`).
   - Our `native_query` (LookML `sql:`, Metabase native, Tableau custom SQL, Power BI `Value.NativeQuery`) maps directly to it. That holds **only if it runs against a Supaboard resource** (same warehouse, same schema names).
   - `origin: bi_compiled` SQL from Metabase is also a candidate.
2. **DAX-against-the-BI-tool is not a Supaboard target.** Supaboard cannot query Power BI or Tableau, so for migration that branch of ADR-8 is irrelevant.
   - Power BI **Import-mode** models whose data sits only in the VertiPaq cache have **no queryable target in Supaboard** until the data is landed somewhere Supaboard can reach.
   - Options: the source system itself, Supaboard's Fivetran-to-Postgres ETL (`src/etl/*`), Palki, or file upload.

---

## 4. Q3: Best integration point

### 4.1 Options

| Path | What it can write | Auth | Fit |
|---|---|---|---|
| **Internal REST API** (`/agents/*`, `/resource/*`, `/dashboards/*`, `/query_builder/*`) | Everything. Notably `PUT /agents/update/agent` accepts `overview`, `domain`, `dbscope`, `master_ruleset`, `table_config`, `verified_queries` in one call (`src/agents/dtos.go:20-34`; route `src/agents/router.go:45`). Knowledge: `POST /agents/dump/knowledge` (multipart, any UTF-8 text including `.md`, 10 MB cap) (`router.go:52,487-518`; `src/agents/extract.go:64-91`). Skills: `/agents/skills/{write,upload,import}` (`router.go:137-139`). Evals: `/agents/evals/create` (`router.go:114`) | Workspace API key → `POST /auth/api-keys/token` → JWT, plus the `x-namespace-ul` header (`src/auth/router.go:33-47`; `src/auth/api_keys.go`). Service accounts exist (`src/roles/service_account.go`) | **Best.** Typed, complete, scriptable, idempotent if we diff. It is undocumented and unversioned, so it is a coupling risk |
| **Supaboard MCP** (`supaboard_teach_agent`) | knowledge (add-only, markdown), memory (≤10/call), rules (≤5/call), skill (compiled by AI, may be declined) (`tool_agent_edit.go:880-1030`). **No table_config, no verified queries, no evals, no dashboards, no data sources** | OAuth/MCP write scope | Good for "Claude migrates for you", interactively. Lossy for bulk import |
| **Skill upload** (`.md`, `.zip` or `.skill` with `SKILL.md`; ≤200 entries, 50 MiB; link import ≤40 refs, 8 MiB) (`overview.mdx:300-308`; `src/agents/skill_upload.go:19-20`; `src/agents/skills.go:331-332`) | One procedure body plus reference files | UI or REST | **Trap:** `read_skill` returns the body and, for each reference, only its URL. It extracts text from PPTX/PDF only (`src/search/tools_skill.go:54-59,94-110`). **Markdown references are never shown to the model.** This contradicts `docs/agent-skill-import.md:48`. Our tree as references would be invisible |
| **Knowledge file upload** (UI or REST) | Markdown docs, re-chunked by an LLM | UI or REST | Good for metrics/domains prose. Retrieval is similarity-based and non-deterministic |
| **Direct Mongo writes** | Anything | DB credentials | Reject: bypasses validation, undo and audit |
| **Files in Git** (our default) | n/a | n/a | Supaboard has no file or Git ingestion for agents. The markdown tree can't be consumed as-is |

### 4.2 Recommended mapping of our output to Supaboard stores [Inference]

| Our artifact | Supaboard destination | Why |
|---|---|---|
| `INDEX.md` global rules (≤ ~10 hard rules: fiscal calendar, currency, exclusions) | `master_ruleset` | Pinned every turn; keep it tiny |
| `INDEX.md` summary and domain list | `overview` (+ `domain[]`) | Pinned; the "most impactful" field |
| `entities/<t>.md` (grain, PK, fields with descriptions, joins with cardinality) | `table_config[resource][database][table].content`, using Supaboard's headings (Table Summary, Granularity, Gotchas, Usecases, plus Columns and Joins) | Only place for column semantics. **Requires a physical binding to `(resource_ul, database, table)`.** Also push a copy to knowledge until Supaboard injects table_config into answers (§2.3 item 4) |
| `metrics/<m>.md` (definition, IR, native query, original expression, examples) | **Knowledge** file per domain or metric (self-contained, small so LLM chunking can't split a metric) | On-demand retrieval; zero cost until relevant |
| `native_query` whose tables bind to a Supaboard resource, **and** which a human or eval has checked | `verified_queries` (title = metric name, description = `definition_en`) | Highest-leverage object. Cap the count: it is pinned and uncapped in the general harness |
| Worked examples / Power BI verified answers | `evals` (prompt + expected SQL) when SQL is available; otherwise knowledge | Drives Supaboard's confidence score |
| `glossary.md` (synonyms) | Knowledge (one file); the 10–20 most ambiguous terms as rules | Name collision: a Supaboard datasite "glossary" is a *saved-query registry*, not a business glossary (`general-harness-tools.md:63-83`) |
| `ir-spec.md` | An agent **skill** whose **body inlines** the spec sections used (not as a reference file), trigger automatic, e.g. "semantic-ir" | Loaded by `read_skill` only when needed. Must be inline (see the trap above) |
| `manifest.json` | Importer state (hashes → Supaboard IDs) for idempotent re-import and diffs | Supaboard has no equivalent |
| `CoverageReport` | Shown to the migrating user; unmapped measures become agent issues or knowledge notes | |

### 4.3 Does Supaboard need structured data rather than markdown? [Inference]
**Yes, for the importer, though not for the model.**
- The importer must route content to different stores and bind tables to resources. It needs the canonical JSON: entities with physical bindings, metrics with IR, native queries with dialect, and visuals.
- The *content* placed into each store is still markdown or SQL, because that is all Supaboard's stores hold.
- So the contract between our tool and Supaboard should be a **versioned JSON bundle**. Markdown is one rendering of it.

---

## 5. Q4: What a full Power BI / Tableau → Supaboard migration requires

| Area | What Supaboard has to receive it [Fact] | What our tool must supply | Gap |
|---|---|---|---|
| **Data sources** | `Resource{name, connection_string, resource_type, resource_sub_type, …}` (`src/resource/schemas.go:6-37`; `src/resource/dtos.go:8-21`). The AI tool `connect_data_source` registers non-secret details only (type ∈ postgres/mysql/mssql/snowflake/bigquery/mongodb/redshift/clickhouse), and the user enters the secret in the panel (`general-harness-tools.md:230`) | Per BI connection: server, database, warehouse, catalog/schema, auth kind, mode (DirectQuery/Import/Live/Extract), mapped to a Supaboard subtype. **No secrets** | Our design reads physical names only "if the BI model reports them" and has no `datasources[]` concept |
| **Table mapping** | `dbscope` and widget `table_mapping` are `(resource, database, table)` | A binding from each BI table/partition to `(source, database/schema, table)`, plus a user-supplied map from source to `resource_ul` | Bindings exist in ADR-3 but aren't first-class or validated |
| **Data reachability** | Live connectors only. ETL options are Fivetran → Supaboard Postgres (`src/etl/fivetran_client.go`), file uploads (databook), and Palki (separate) | Flag Import/Extract-only tables, calculated tables, and Power Query (M) transforms that don't exist in the warehouse | Not in the design. These are migration blockers that need a report |
| **Metrics** | No metric store. Verified queries, knowledge, rules | IR + definition + native query, routed as in §4.2 | Fits with the exporter. True metric parity would need a Supaboard metric object (Supaboard-side work) |
| **Dashboards / reports** | `DashboardGroup` → `Dashboard` → `DashboardWidget{name, wtype, axis_x/y, width, height, data, extra_data}` (`src/dashboards/schemas.go:9-106`). Grid is 48 columns (`general_dashboard.go:592-594`). Widget data = `{display_widget: chart\|table\|kpi, query:{query}, resource_ul, database, table_mapping[], data:{…metadata:{preferred_chart, x_axis_name, y_axis_name}}}` (`general_dashboard_widgets.go:336-395`). Text, image and embed widgets also exist (`general_dashboard.go:518,539,564`). 38 chart types (`src/data_connector/dtos/chart_types.go:6-17`). Created by the agent with `create_dashboard` / `add widget` from a **query `result_id`** (`general_dashboard.go:666-720`), so a widget always carries a concrete executed query | Report pages and visuals: type, measures (IR refs), dimensions, visual-level filters, sort, top-N, layout, titles, formats | **Missing.** ADR-5 and the driver set ignore reports and visuals |
| **Filters / slicers / parameters** | Dashboard filter fields `{key, label, type, operator, selection_mode, column, table, applicable_widget_uls}` (`general-harness-tools.md:95`). The AI creates fields with `add_filter` (`src/centralised-ai/general_dashboard_filters.go:404`); `general-harness.md:28` says otherwise but is out of date. Saved queries have typed variables (`src/query_builder/schemas.go:17-37`) | Slicers, page/report filters, What-If and Tableau parameters | Yes |
| **Dashboard environments** | `DashboardEnvironment.resource_map` remaps sources per environment (`src/dashboards/schemas.go:129-141`) | Map dev/prod BI workspaces | Useful hook; nothing needed from us |
| **Permissions** | Workspace RBAC (editor/admin/owner); agent `access_users`; dashboard shares/viewers; workspace `denied_tables`/`denied_columns`/`denied_actions` (`src/centralised-ai/policy.go:17-23`) | BI roles, RLS DAX filters, OLS, Tableau user filters / entitlement tables | **Attribute-based row-level security is not shipped.** The legal copy is gated "[Publish only once row- and column-level security has shipped.]" (`SB/development/backend/docs/legal/sla-and-security.md:66,74`). RLS can only be *documented and reported*, not migrated |
| **Usage / certification** | None stored | Drives prune and ranking | Used only on our side |

**Answer to "do our drivers need reports and visuals?":** yes, for migration. **[Inference]**
- Without them we can migrate *knowledge* but not *dashboards*, and dashboards are what BI users see.
- They also give the best usage signal for pruning (ADR prune pass), and they supply the questions that become evals and verified queries.
- Platform availability: Power BI PBIR/PBIX `report.json` / Fabric `getDefinition` on reports, Tableau workbook XML (`.twb/.twbx`) worksheets and dashboards, Metabase cards and dashboards (REST), Looker dashboards (LookML/API).

---

## 6. Q5: Gap analysis

| Design element | Verdict | Detail |
|---|---|---|
| ADR-1 drivers own normalization | **Fits** | Unaffected |
| ADR-2 canonical superset of Ossie | **Needs changes** | Add `datasources[]` (connection descriptors, mode), first-class `bindings`, and an optional `presentation` model (reports, pages, visuals, filters). Add `security` (roles, RLS filter exprs as IR predicates, OLS) |
| ADR-3 metric definition + native_query + expression + IR | **Fits, with emphasis** | `native_query` gets higher priority: it is the only thing Supaboard can use as a verified query. Add `binding_status` per metric (bound / partially / unbound / bi-only) |
| ADR-4 own DAX parser | **Fits** | Also needed for RLS filter DAX and visual-level measure references |
| ADR-5 semantic layer only, no warehouse | **Conflict (partial)** | We can still avoid *connecting to* warehouses. But migration needs (a) connection metadata, (b) report/visual extraction and (c) binding validation. Proposal: allow **offline validation against a Supaboard schema snapshot file** (exported by Supaboard), never live connections (ADR-12 below) |
| ADR-6 deterministic, LLM-free | **Fits on our side** | Note that Supaboard re-chunks knowledge with an LLM (`mem1 README.md:82`), so determinism ends at the boundary. Mitigate by emitting small, self-contained knowledge docs |
| ADR-7 TypeScript on Bun | **Fits well** | The backend is **Go, not Python**. The frontend and six backend sidecars are Bun/TS (`services/*/Dockerfile: FROM oven/bun:1-slim`). Our tool can ship as a CLI *and* later as a Supaboard sidecar container, mirroring mem1/make-ppt. A Python-SDK concern doesn't apply. No Go port is needed: the integration is an HTTP API |
| ADR-8 agents generate queries at runtime | **Confirmed** | Supaboard's analyst, dashboard builder and datasite builder all author queries at runtime against live sources. For dashboard migration, let **Supaboard's agent** materialize each visual's query from our visual spec + IR (create via `query_data` → `create_dashboard`). We never emit SQL ourselves |
| Output: INDEX / domains / entities / metrics / glossary / ir-spec / manifest | **Needs an adapter** | Not consumable as files. Needs routing to typed stores (§4.2). `ir-spec.md` must be **inlined into a skill body**; as a reference file the model never sees it |
| Token budgets | **Needs a target profile** | Supaboard pins rules + all verified queries + overview every turn. Budget those as one ≤ ~8 KB pinned block (our INDEX target). Everything else goes on demand |
| Exporters: Ossie, ktx | **Add `exporters/supaboard`** | Yes, needed (ADR-9) |
| Glossary naming | **Minor** | Avoid "glossary" in Supaboard-facing names (it collides with datasite glossary = saved queries) |
| Benchmark | **Needs a Supaboard track** | Use Supaboard evals (prompt + expected SQL) as the harness. The ADR-8 benchmark then measures the real consumer |
| RLS notes | **Needs a mapping report** | No Supaboard target for attribute RLS yet; produce a manual checklist + `denied_tables/columns` suggestions |

Direct answers:
- **Supaboard exporter needed?** Yes. Markdown alone can't populate typed stores, bind tables to resources, or keep pinned cost low.
- **Report and visual extraction?** Yes, for dashboard migration and for usage-based pruning. Make it an optional driver capability (`extractPresentation`) so context-only users pay nothing.
- **Field binding more important?** Yes, it becomes the critical path. An unbound metric can't be queried, verified or turned into a widget in Supaboard.
- **"No warehouse" scope vs migration?** It partly conflicts. Keep "no live connections", but add connection metadata, data-reachability reports and offline binding validation.
- **TS/Bun vs backend language?** No conflict. The backend is Go (not Python), and Supaboard already runs Bun services.

---

## 7. Q6: Proposed ADRs

> **Status (2026-10-13):** adopted in [architecture.md](../architecture.md). ADR-11 was changed: dashboards migrate as **prompt files** that Supaboard's AI builds, not through a dashboard-API mapping. ADR-12 was approved.

### ADR-9: Add `exporters/supaboard` with a versioned bundle and a loader
- **Context:**
  - Supaboard stores context in typed stores with different costs: pinned rules, overview and verified SQL; on-demand knowledge, table docs and skills.
  - The markdown tree can't be ingested.
  - Supaboard has no import feature.
- **Decision:**
  - `exporters/supaboard` emits `supaboard-bundle.json` (versioned schema) with:
    - `agent{overview, domain[], rules[]}`;
    - `table_docs[{binding, markdown}]`;
    - `verified_queries[{title, description, sql, dialect, binding, source}]`;
    - `knowledge_docs[{title, markdown}]`;
    - `skills[{name, description, body}]` (with the IR spec inlined);
    - `evals[{prompt, expected_sql, resource}]`;
    - `dashboards[]` (ADR-11);
    - `datasources[]` (ADR-10);
    - `report{coverage, blockers}`.
  - A separate `supaboard-load` command (same package) applies it through the REST API with a workspace API key. It supports `--dry-run`, diffs against the manifest hashes for idempotent re-import, and never deletes user-authored content.
- **Rules:**
  - The pinned block (overview + rules + verified queries) has its own token budget (default 8 KB). Rules ≤ 10.
  - Verified queries come only from bound native queries, ranked by usage.
  - The importer writes table docs *and* a knowledge copy until Supaboard surfaces table_config at answer time.
- **Consequence:** the canonical JSON is the contract. Markdown and Supaboard are two renderings. The importer is the only Supaboard-coupled code. It targets an undocumented API, so pin it to a tested Supaboard version.

### ADR-10: Data sources and physical bindings are first-class
- **Decision:**
  - Core gains `datasources[]`: `{id, platform_conn_ref, kind: postgres|snowflake|…|unknown, host, database, schema, mode: direct|import|extract|live, secrets: none}`.
  - Every entity and field gets a `binding{datasource, database, schema, table, column | path}` with `status: bound|inferred|unbound|bi_only`.
  - Users supply a `bindings.yaml` that maps datasources to Supaboard `resource_ul` (and renames schemas).
  - The coverage report lists unbound or bi_only objects as **migration blockers**: Import-mode tables, calculated tables, M transforms, extracts.
- **Consequence:** ADR-8 mitigation 3 ("complete field bindings") becomes a build gate for the Supaboard target, with a configurable failure threshold.

### ADR-11: Optional presentation extraction for dashboard migration
- **Decision:**
  - Drivers may implement `extractPresentation()`, producing `reports → pages → visuals{type, title, measures[metric refs], dimensions[], filters[IR predicates], sort, top_n, layout{x,y,w,h}, format}` plus `slicers/parameters`.
  - `exporters/supaboard` maps visual types onto Supaboard's 38 chart types plus table, KPI and text, and rescales layout to the 48-column grid. Unmappable visuals get a `fallback` and a report entry.
  - **We emit visual specs, not SQL.** Supaboard's agent materializes each widget: write the query from IR + bindings → `query_data` → `create_dashboard`.
  - Slicers become filters the AI creates with `add_filter`.
- **Consequence:** consistent with ADR-8, and it gives usage signals for pruning.

### ADR-12: Amend ADR-5 scope for migration
- **Decision:**
  - Still no live warehouse connections or query execution.
  - In scope: BI connection metadata, report/visual definitions, RLS/OLS definitions.
  - Allow an **optional offline catalog input**: a schema snapshot exported from Supaboard (resource → database → table → columns). It validates bindings deterministically (column exists, type compatible), and it can turn `inferred` bindings into `bound`.

### ADR-13: Security is migrated as a report, not as policy
- **Decision:**
  - Extract roles, RLS filters (as IR predicates plus the original DAX/calc) and OLS.
  - Emit a security report with:
    - suggested `denied_tables`/`denied_columns`;
    - agent `access_users` and per-agent `dbscope` splits for coarse cases;
    - a manual checklist for attribute-based RLS.

    Attribute-based RLS has no Supaboard target until it ships.
  - Never export credentials or user PII beyond role names.

### ADR-14: Supaboard-specific token profile and naming
- **Decision:**
  - The context builder supports target profiles. The `supaboard` profile:
    - keeps everything pinned within one budget;
    - sizes knowledge docs so one metric is one self-contained doc (≤ ~1.5 KB), to survive LLM re-chunking;
    - inlines `ir-spec.md` sections into a skill body;
    - avoids the term "glossary" in Supaboard-facing titles.

### ADR-7 (affirm)
- TypeScript on Bun stands.
- Record that Supaboard's backend is Go with Bun sidecars, so a future "migration service" can run as an `oven/bun` sidecar beside mem1, with no language bridge.

### Asks for the Supaboard side (outside this repo) [Inference]
1. Inject `table_config` content for in-scope tables into `get_schemas` results. Today only table names reach the analyst.
2. Let `read_skill` inline text/markdown reference files, as `docs/agent-skill-import.md` claims, or document that it doesn't.
3. Cap and rank verified queries in the general harness's pinned prompt. v3 caps at 10; general doesn't.
4. A bulk, versioned import endpoint (`POST /agents/{ul}/import`) that accepts the bundle atomically with undo, plus programmatic dashboard filter-field creation.
5. Longer term, a metric object (name, definition, IR, SQL per resource) so migrated metrics aren't split across rules, knowledge and SQL.

---

## 8. Open questions
- Can Mongo-backed query results become live dashboard widgets? The error text suggests only SQL/Python can (`general_dashboard_widgets.go:37-38`), but I didn't verify this further.
- Is there a stable external API contract? `docs/api-reference` is a placeholder, and `swagger.json` exists in `SB/development/backend/docs/` but wasn't reviewed for stability guarantees.
- Will Supaboard add per-user attribute RLS soon? This decides whether ADR-13 grows a policy exporter.
- Does product want migration driven by the in-app agent (MCP/tools, interactive) or by a batch importer? This recommendation supports both: the bundle is shared, and the loader and agent are two appliers.
