# Landscape and prior art: BI semantic layer to agent context

Research date: 2026-10-13. Sources are linked inline. Items marked **[unverified]** could not be confirmed from a primary source during this pass. Items marked **[prior knowledge]** summarize well-established official docs that were not re-fetched for this report.

---

## 1. TL;DR

- **A neutral interchange standard now exists.** Open Semantic Interchange (OSI) became **Apache Ossie (incubating)** in July 2026. It is Apache-2.0 licensed and its core entities are semantic model, datasets, fields, relationships, metrics, and `ai_context`. It is still a pre-1.0 draft (`0.2.0.dev0`). Our normalizer should be a near-superset of Ossie so that it can export to it. ([ossie.apache.org](https://ossie.apache.org/), [spec.md](https://raw.githubusercontent.com/open-semantic-interchange/OSI/main/core-spec/spec.md))
- **Every BI vendor now ships its own MCP server**: Power BI (authoring MCP plus Fabric IQ MCP), Tableau (`tableau/tableau-mcp`), Metabase (built-in `/api/mcp` since v60), and Looker (MCP Toolbox). Each one exposes only its own platform, live, and needs credentials at query time. None of them produces portable, reviewable, offline context files.
- **Catalogs** (Atlan, DataHub, OpenMetadata, Select Star, Secoda, Coalesce Catalog) already ingest Power BI, Tableau, and Metabase and expose that metadata over MCP. Their connectors favor *lineage and inventory*, not complete *semantic definitions* such as DAX bodies, calculated-field formulas, and metric filters. They also deliver it as search APIs, not compact curated files.
- **The closest direct competitor is `Kaelio/ktx`.** It is Apache-2.0, has about 1.6k stars, and is YC-backed. It writes `semantic-layer/*.yaml` plus `wiki/*.md` into git and serves them over MCP and a CLI. Its listed integrations are dbt, MetricFlow, LookML, Looker, Metabase, and Sigma. Power BI and Tableau are not mentioned in its README. ([kaelio.com](https://www.kaelio.com/), [GitHub](https://github.com/Kaelio/ktx))
- **The likely differentiation** is Power BI and Tableau depth, deterministic markdown that is cheap in tokens and follows progressive disclosure, and Ossie export. The product would be a compiler, not a platform.

---

## 2. Standards a normalized schema could reuse or align with

### 2.1 Open Semantic Interchange (OSI), now Apache Ossie (incubating)
- **History.** The v1 spec was published on 2026-01-27 under Apache 2.0 at [github.com/open-semantic-interchange/OSI](https://github.com/open-semantic-interchange/OSI) ([Snowflake blog](https://www.snowflake.com/en/blog/open-semantic-interchanges-specs-finalized/)). The project was accepted into the Apache Incubator and renamed **Ossie** on 2026-07-10 ([ossie.apache.org](https://ossie.apache.org/), [incubator proposal](https://cwiki.apache.org/confluence/spaces/INCUBATOR/pages/430408796/OssieProposal)).
- **Members.** Snowflake, dbt Labs, Salesforce/Tableau, Databricks, Atlan, DataHub, Collate (OpenMetadata), Select Star, Cube, AtScale, Omni, Sigma, ThoughtSpot, Qlik, Lightdash, Hex, Honeydew, Coalesce, Mistral AI, and others ([Snowflake blog](https://www.snowflake.com/en/blog/open-semantic-interchanges-specs-finalized/)). In April 2026 another 14 organizations joined, including Metabase, Oracle, Dremio, and Dataiku ([April update](https://ossie.apache.org/updates/osi-april-2026-community-update/)). Denodo joined in March 2026 ([press release](https://denodo.com/en/press-release/2026-03-24/denodo-joins-snowflake-and-industry-leaders-advance-data-and-ai-interoperability-through-open)). **Microsoft (Power BI) does not appear in any member list we found.**
- **Spec status.** The current draft is `0.2.0.dev0` ("unreleased; the schema may change"). The GitHub Releases section is empty. Open questions include how to represent metrics and derived logic portably, and how to align with catalogs ([April update](https://ossie.apache.org/updates/osi-april-2026-community-update/)).
- **Core entities** ([spec.md](https://raw.githubusercontent.com/open-semantic-interchange/OSI/main/core-spec/spec.md)):
  - **Root.** One model per document, with `version`, `name`, `description`, `ai_context`, `datasets` (required), `relationships`, `metrics`, and `custom_extensions`.
  - **Dataset.** A fact or dimension entity with `name`, `source` (table, view, or query), `primary_key`, `unique_keys`, `description`, `ai_context`, and `fields`.
  - **Field.** A row-level attribute with `name`, `expression` (a list of `{dialect, expression}`), `dimension.is_time`, `label`, `description`, `datatype`, and `ai_context`.
  - **Relationship.** A foreign-key link from the many side to the one side, with `from`, `to`, `from_columns`, and `to_columns` (composite keys allowed).
  - **Metric.** An aggregate expression that can span datasets, with `expression` per dialect, `description`, and `datatype`.
  - **`ai_context`.** Either a string or an object `{instructions, synonyms[], examples[]}`. It can be attached at every level.
  - **`custom_extensions`.** A list of `{vendor_name, data(JSON string)}` for vendor-specific attributes.
  - **Dialects.** These are declared per expression, using enum values such as `ANSI_SQL` and `OSSIE_SQL_2026`.
- **Repo layout.** `core-spec/` (spec.md, spec.yaml, ossie-schema.json), `converters/` (dbt, GoodData, Polaris, Salesforce), `examples/` (TPC-DS), `validation/`, `cli/`, `python/`, `ontology/` ([repo](https://github.com/open-semantic-interchange/OSI)). **No Power BI, Tableau, or Metabase converters exist yet. That gap is an opportunity.**
- **Implication.** `ai_context` (instructions, synonyms, examples) is the slot where BI-tool business definitions belong. Ossie has no first-class place for **DAX or Tableau calc expressions**, **report/dashboard usage**, **verified queries**, **filters or segments**, or **certification/ownership**. We can carry those through `custom_extensions` or our own schema.

### 2.2 dbt MetricFlow semantic models
- **License.** MetricFlow was open-sourced under Apache 2.0 on 2025-10-14, explicitly to support OSI ([dbt blog](https://www.getdbt.com/blog/open-source-metricflow-governed-metrics), [PR Newswire](https://tools.prnewswire.com/en-us/live/20813/release/20251014EN96968)). The spec lives in `dbt-semantic-interfaces` (Apache 2.0).
- **Core entities** [prior knowledge, legacy spec]:
  - `semantic_models`, each with `model` (a ref), `entities` (primary, unique, foreign, or natural join keys), `dimensions` (categorical or time, with granularity), `measures` (with `agg`, `expr`, `agg_time_dimension`, and non-additive dimension), and `defaults`.
  - `metrics`, of type simple, ratio, cumulative, derived, or conversion, with `filter` and `label`.
  - `saved_queries`.
- **Joins** are inferred from shared entity names. This is the "entity hop" model.
- **2026 changes.** dbt docs say that dbt Core v1.12+ can define semantic models in the "Apache Ossie" format, and that a new YAML spec applies to 1.12+ ([About MetricFlow](https://docs.getdbt.com/docs/build/about-metricflow), [dbt agent skill](https://www.vibeindex.ai/skills/dbt-labs/dbt-agent-skills/building-dbt-semantic-layer)). **[unverified: the exact new field names]**

### 2.3 Cube data model
- **Core entities.**
  - `cubes`, with one cube per business entity ([docs](https://docs.cube.dev/docs/data-modeling/cubes)). Each cube has `sql_table`/`sql`, `joins` (relationship: one_to_one, one_to_many, or many_to_one), `dimensions` (type, primary_key), `measures` (count, sum, avg, count_distinct, number, and so on, with filters), `segments` (named filters), `pre_aggregations`, and `meta`.
  - `views`, which are curated facades that select members across joined cubes and reuse cube pre-aggregations ([concepts](https://cube.dev/docs/schema/fundamentals/concepts)).
  - `hierarchies` and `folders` in views [prior knowledge].
- **Takeaway.** Views are the "agent-facing" surface. That idea maps well to a per-topic markdown file.

### 2.4 LookML [prior knowledge]
- **Entities.**
  - `model` holds `connection` and `explore`s. An explore is a join graph rooted at a view, and each join has a `relationship` and `sql_on`.
  - `view` holds `sql_table_name` or `derived_table`, plus `dimension`, `dimension_group` (timeframes), `measure` (type, filters), `filter`, and `parameter`.
  - Other entities: `sets`, `label`, `description`, `group_label`, `hidden`, `tags`.
- **AI evidence.** Google claims Looker's semantic layer reduces gen-AI data errors by "up to two-thirds" in internal tests ([Google Cloud blog](https://cloud.google.com/blog/products/data-analytics/gemini-in-looker-deep-dive)). Looker MCP is available via MCP Toolbox, and Next '26 added Knowledge Catalog integration, which turns Looker metadata into a semantic graph ([Next '26](https://cloud.google.com/blog/products/business-intelligence/looker-updates-for-agentic-bi-at-next26)).

### 2.5 Malloy
- Malloy is a modeling and query language from the Looker founder's team. Its constructs are `source` (table plus `join_one`/`join_many`), `dimension`, `measure`, `view`, and named queries.
- **Malloy Publisher** serves models over REST and has a built-in MCP server at `localhost:4040/mcp` ([docs](https://docs.malloydata.dev/documentation/user_guides/publishing/mcp_agents)). The language is still labeled experimental on npm. **[unverified: 2026 version status]**

### 2.6 Snowflake semantic views and Cortex Analyst YAML
- **Top-level keys** ([YAML spec](https://docs.snowflake.com/en/user-guide/views-semantic/semantic-view-yaml-spec)): `name`, `description`, `tables`, `relationships`, `variables`, `metrics`, `verified_queries`, `custom_instructions` (legacy), `module_custom_instructions` (`sql_generation`, `question_categorization`), `max_staleness`, and `tags`.
- **Per table:**
  - `base_table`, `primary_key`, `unique_keys`.
  - `dimensions`, with `synonyms`, `sample_values`, `is_enum`, and an optional `cortex_search_service` for high-cardinality value lookup.
  - `time_dimensions`.
  - `facts` (row-level), with `access_modifier`.
  - `metrics`, with `non_additive_dimensions` and `using_relationships`.
  - `filters` (named predicates).
- **Relationships** use `left_table`/`right_table` and `relationship_columns`, which also support range joins.
- **Verified queries** have `question`, `sql`, `verified_by`, and `use_as_onboarding_question`.
- **Takeaway.** Snowflake's spec is the most "LLM-shaped" of the schemas. It is the best template for which AI-facing attributes to keep: synonyms, sample values, enums, verified Q&A, and custom instructions.

### 2.7 Databricks metric views and Genie
- Metric views are YAML registered in Unity Catalog ([docs](https://docs.databricks.com/aws/en/metric-views), [YAML reference](https://learn.microsoft.com/en-us/azure/databricks/business-semantics/metric-views/yaml-reference)).
- **Keys:** `version` (for example 1.1), `source` (table, view, SQL, or another metric view), `joins` (star or snowflake), `dimensions`/`fields`, `measures`, `filter`, and comments and synonyms.
- Metric views are consumed by AI/BI dashboards, **Genie spaces**, and alerts. Genie spaces add instructions, example SQL, and trusted assets [prior knowledge].

### 2.8 AtScale SML
- SML was open-sourced in September 2024 under Apache ([AtScale](https://www.atscale.com/?p=24211), [BusinessWire](https://www.businesswire.com/news/home/20240910415282/en)). It is YAML and supports tabular and multidimensional models.
- **Objects:** `catalog`, `model`, `dataset`, `dimension` (with hierarchies and levels), `metric`, `metric_calc`, `relationships`, `connection`, and `composite_model`.
- Its feature set includes semi-additive measures, many-to-many relationships, and inheritance and composability. **[object list partially from prior knowledge; repo `semanticdatalayer/sml` not re-fetched]**
- **Relevance.** SML is the closest open format to Power BI and SSAS concepts such as hierarchies, semi-additive measures, and calculation groups. It is a useful reference for mapping DAX-heavy models.

### 2.9 OpenLineage [prior knowledge]
- **Core object model:** `Run` (runId and facets), `Job` (namespace, name, facets), and `Dataset` (namespace, name, with input and output facets), emitted as `RunEvent`s (START, COMPLETE, FAIL).
- **Facets** are extensible JSON (schema, columnLineage, sql, documentation, ownership).
- **Relevance.** OpenLineage is a lineage format, not a semantic format. Use its **dataset naming convention** (`namespace` plus `name`) for physical source identity, and optionally use `columnLineage` to say where a measure comes from. Do not model the semantics in it.

### 2.10 BI-native semantic artifacts (what our connectors will actually read)

| Platform | Semantic artifacts | Access path | Notes |
|---|---|---|---|
| Power BI / Fabric | Semantic model in TMDL or TMSL: tables, columns, **measures (DAX)**, relationships, hierarchies, calculation groups, perspectives, RLS roles, display folders, descriptions; LSDL holds the linguistic schema, plus "Prep data for AI" (AI data schema, AI instructions, verified answers) | Scanner/Admin API with DAX and mashup expressions enabled; XMLA; PBIP/TMDL files in git | AI instructions and AI data schema are saved to the **LSDL** ([MS Learn](https://learn.microsoft.com/en-us/power-bi/create-reports/copilot-prepare-data-ai)). Fabric IQ (GA at Build 2026) can generate ontologies from semantic models ([letsdatascience](https://letsdatascience.com/news/microsoft-expands-fabric-iq-as-a-context-layer-for-ai-agents-e9a90bd8)) |
| Tableau | Published and embedded data sources, fields, **calculated-field formulas**, LOD calcs, parameters, sets, groups, hierarchies, Pulse metric definitions; Tableau Semantics (Tableau Next / Data 360) | Metadata API (GraphQL), REST API, `.tds`/`.twb` XML | Tableau Semantics underpins Agentforce for Analytics ([Information Lab](https://www.theinformationlab.co.uk/community/blog/tableau-next-semantic-layer-data-cloud)). **[unverified: Metadata API calc-formula field completeness]** |
| Metabase | Table and field metadata (semantic types, descriptions), Models, Metrics/Measures, Segments, Glossary, Library (Data Studio, March 2026) | REST API; serialization (Enterprise Edition) | Data Studio is a semantic layer ([blog](https://metabase.com/blog/meet-data-studio-semantic-layer)). v60 made AI features open source and added an official MCP ([release](https://www.metabase.com/releases/metabase-60)) |

---

## 3. Competitors and adjacent products

### 3.1 BI vendors' own MCP and AI-context features (threat: "good enough" inside each tool)
- **Power BI.** Microsoft's docs (updated September 2026) split the MCP servers into two groups ([MS Learn](https://learn.microsoft.com/en-us/power-bi/developer/mcp/)):
  - The **Power BI Authoring (Modeling) MCP** server ([GitHub](https://github.com/microsoft/powerbi-modeling-mcp)) is local or hosted, edits TMDL/PBIP, and is in public preview.
  - **Fabric IQ MCP** answers questions over semantic models and ontologies.
  - "Prep data for AI" (AI data schemas, verified answers, AI instructions) is in preview ([MS Learn](https://learn.microsoft.com/en-us/power-bi/create-reports/copilot-prepare-data-ai)).
- **Tableau.** The official [tableau/tableau-mcp](https://glama.ai/mcp/servers/@tableau/tableau-mcp) server is TypeScript, published as `@tableau/mcp-server`, with a hosted endpoint at `mcp.tableau.com` using OAuth 2.1 ([mcpservers.org](https://mcpservers.org/en/servers/tableau/tableau-mcp)). It is a live query and metadata API, not a file export. **[unverified: license; recalled as Apache-2.0]**
- **Metabase.** The official MCP server is built into Metabase (`https://<host>/api/mcp`, Streamable HTTP, on the Agent API, with user-scoped permissions) ([mcpservers.org](https://mcpservers.org/servers/metabase-mcp-server), [Metabase 60](https://www.metabase.com/releases/metabase-60)). Community servers exist: [CW-Codewalnut/metabase-mcp-server](https://github.com/CW-Codewalnut/metabase-mcp-server) (MIT), `metabase-mcp-plus` (MIT), and `DominikPollok/mcp-for-metabase` (GPL-3.0 per one listing, **[unverified]**).
- **Looker.** MCP Toolbox, Conversational Analytics API, and Knowledge Catalog semantic graph (preview) ([Next '26](https://cloud.google.com/blog/products/business-intelligence/looker-updates-for-agentic-bi-at-next26)).
- **Tableau Next and Salesforce.** Tableau Semantics, which is GA, and Agentforce for Analytics ([TC25 recap](https://www.tableau.com/blog/top-10-announcements-keynote-tc25)).

### 3.2 Data catalogs with BI connectors and MCP servers

| Product | BI connectors | Agent surface | License / model |
|---|---|---|---|
| **DataHub** | Power BI, Tableau, Metabase, Looker, Superset, Sigma, and more | MCP server (self-hosted for Core; managed in Cloud ≥ v0.3.12); "Context" add-on with scoped agents in public beta ([docs](https://docs.datahub.com/docs/managed-datahub/build-a-data-agent/connect-to-datahub-agent)); Cloud 2.0 ships OAuth and a Claude connector ([DataHub](https://datahub.com/?p=15347)) | Apache 2.0 ([FAQ](https://docs.datahub.com/docs/faq)); Python `acryl-datahub` |
| **OpenMetadata (Collate)** | Power BI, Tableau, Metabase, Looker, and more | MCP server; **2.0 positioned as the "Open Context Layer for AI Agents"**, built on context, ontology (OWL/RDF), and memory ([blog](https://blog.open-metadata.org/announcing-openmetadata-2-0-the-open-context-layer-for-ai-agents-83b8ce8b9dde)) | Apache 2.0 ([llms-full.txt](https://open-metadata.org/llms-full.txt)) |
| **Atlan** | Power BI, Tableau, and 400+ sources | Hosted MCP (OAuth), Context Studio; claims a "38% SQL accuracy lift" from governed metadata ([Atlan](https://atlan.com/know/what-is-atlan-mcp/)) **[vendor claim]** | Commercial |
| **Select Star** | Major BI tools | MCP exposing metadata, lineage, semantic models, and glossary ([Select Star](https://www.selectstar.com/product/mcp-for-data)) | Commercial |
| **Secoda** | Major BI tools | MCP tools: `search_data_assets`, `retrieve_entity`, `entity_lineage`, `glossary` ([Secoda blog](https://www.secoda.co/blog/model-context-protocol-secoda), [ToolRadar](https://toolradar.com/tools/secoda-mcp)) | Commercial |
| **Coalesce Catalog (ex-CastorDoc)** | Major BI tools | MCP integration via Catalog API token ([docs](https://docs.coalesce.io/docs/catalog/developer/mcp-integration)) | Commercial |

**Can DataHub or OpenMetadata connectors be reused?** Both are Apache 2.0 and Python, so the code can be studied, vendored, or forked with attribution and a NOTICE file.
- **DataHub Power BI** ([docs](https://docs.datahub.com/docs/generated/ingestion/sources/powerbi)):
  - Uses the Admin scanner API, with metadata enhancement for DAX and mashup expressions, plus per-workspace public APIs.
  - Extracts dataset tables, **columns, and measures**, workspaces, reports and pages, and tiles, and parses M-Query for lineage. Native SQL parsing only covers Snowflake, Redshift, Oracle, and ODBC.
  - **Does not document relationships** or whether DAX text is stored.
- **DataHub Tableau** ([docs](https://docs.datahub.com/docs/generated/ingestion/sources/tableau)):
  - Uses the Metadata GraphQL API.
  - Extracts workbooks, sheets, published and embedded data sources, custom SQL, and column-level lineage.
  - **Calculated-field formulas are not documented.** It needs the Site Administrator Explorer role and is subject to `NODE_LIMIT_EXCEEDED` paging limits.
- **DataHub Metabase** ([docs](https://docs.datahub.com/docs/generated/ingestion/sources/metabase)):
  - Extracts dashboards, cards, models, and collections, with SQLGlot lineage.
  - **Metrics and segments are not documented.**
- **OpenMetadata Power BI** ([docs](https://docs.open-metadata.org/latest/connectors/dashboard/powerbi)):
  - Uses the Admin `GetScanResult` API. Data models (datasets, dataflows, datamarts) get tables and columns only when enhanced metadata is enabled, and DAX is parsed for lineage.
  - Measures are not documented as first-class entities.
- **Verdict.** These connectors are excellent references for **auth, scanner-API paging, permission pitfalls, and M/SQL lineage parsing**. They are **lineage-first** and drop or flatten the semantic payload that we need: DAX bodies, relationship cardinality and direction, calc formulas, metric filters, and AI instructions. The best approach is to study their API handling and write thin extractors that keep the full semantics. Depending on the DataHub ingestion framework would be heavy.

### 3.3 Semantic layer vendors moving into agent context
- **dbt.** Semantic Layer, dbt MCP server, and the agent skills repo `dbt-labs/dbt-agent-skills`. dbt also published a benchmark showing the semantic layer winning (see the evidence doc).
- **Cube.** Positions itself as the semantic layer for agents, with an analytics MCP server ([Cube](https://cube.dev/articles/analytics-mcp-server)).
- **AtScale.** SML, plus a Cortex Analyst integration and a claimed 100% on its own NLQ benchmark ([AtScale](https://atscale.com/blog/semantic-layer-cortex-analyst-accuracy/)).
- **Snowflake.** Semantic views and the "Agent Context Layer" ([blog](https://snowflake.com/en/blog/agent-context-layer-trustworthy-data-agents/)).
- **Databricks.** Metric views and Genie.
- **Microsoft.** Fabric IQ ontology.
- **Honeydew, Omni, Lightdash.** These are OSI members **[not individually researched]**.

### 3.4 "Context layer" startups
- **Kaelio / ktx** is the most direct overlap ([site](https://www.kaelio.com/), [GitHub](https://github.com/Kaelio/ktx)).
  - Apache 2.0, TypeScript CLI plus Python semantic engine, `npm i -g @kaelio/ktx`.
  - Ingests warehouses, BI, modeling code, query history, and docs. It **proposes context updates for human review** as git diffs in `semantic-layer/<conn>/*.yaml`, `wiki/global/*.md`, and `wiki/user/<id>/*.md`.
  - Compiles governed SQL and serves it over MCP and the CLI.
  - Claims "#1 on Spider 2.0-Lite" **[unverified]**.
  - BI list: Looker, Metabase, Sigma. Power BI and Tableau appear only as "rolling out" logos.
  - ktx Cloud is a paid product.
- **Jedify** raised a $24M Series A on 2026-06-10, led by Norwest with Snowflake Ventures. It builds a "context graph" for agents ([Pebblous](https://blog.pebblous.ai/blog/jedify-agent-context-layer/en/)).
- **Qontext** raised a $2.7M pre-seed in February 2026 for a generic AI context layer ([Tech.eu](https://tech.eu/2026/02/05/qontext-closes-27m-pre-seed-round-to-develop-a-context-layer-for-ai/)).
- **Tellius, Quantexa, and Arango** use "context layer" marketing ([Tellius](https://www.tellius.com/resources/blog/what-is-a-context-layer-for-ai-agents-the-definitive-guide-for-2026)). Gartner reportedly says AI-ready semantic data could improve agentic accuracy by up to 80% by 2027 ([mexicobusiness.news](https://mexicobusiness.news/cloudanddata/news/context-layer-key-scalable-ai-agents-gartner)) **[unverified primary]**.
- **GenBI tools with their own semantic layers:** **Wren AI** (Apache 2.0, MDL semantic layer, 20+ sources) ([PyPI](https://pypi.org/project/WrenAI/)) and **Vanna** (MIT, RAG over DDL, docs, and SQL; possibly archived in March 2026 **[unverified]**).

### 3.5 Open-source projects on GitHub
- **[Osc2405/pbi-context](https://github.com/Osc2405/pbi-context)** (MIT, about 15 stars, v1.1.0, formerly `pbi-docs`, July and August 2026). This is a near-exact miniature of our Power BI path.
  - Reads `.pbit` or PBIP/TMDL.
  - Emits `model_documentation.md` (summary, tables, measures grouped by category, DAX, a Mermaid ER diagram, an agent usage guide with sample questions), plus `agent_context.json` (top 20 measures, temporal columns, sample questions), `model_context.jsonl` (one record per entity for RAG), `index.json`, and `tables/<T>.json`.
  - Offers a read-only MCP server and model diff and impact analysis.
  - It validates our design. It also shows that a single-platform version is easy to build.
- **[RuiRomano/powerbi-agentic-mcp-cloud-agent](https://tomevault.io/tome/RuiRomano/powerbi-agentic-mcp-cloud-agent)** is a sample from a Microsoft PM, with a skill that generates markdown docs for semantic models.
- **[HBBH11/TMDL-SKILL](https://github.com/HBBH11/TMDL-SKILL)** is a Claude skill for TMDL (one commit).
- **Metabase MCP servers** are listed in 3.1. Tableau community MCP servers exist, for example `datalabs89/tableau-mcp` ([Glama](https://glama.ai/mcp/servers/datalabs89/tableau-mcp)).
- **Generic projects:** [MotleyAI SLayer](https://github.com/topics/semantic-layer) (a lightweight semantic layer for agents) and Synmetrix (built on Cube).
- **Gap observed:** we found **no OSS tool that normalizes Power BI, Tableau, and Metabase into one schema and compiles it to agent markdown**. This was based on searches for "powerbi to markdown llm", "semantic layer llm context", and "tableau metadata llm". Absence of evidence is not proof.

---

## 4. Where our product could be different

1. **Cross-BI normalization, with the platforms the incumbents skip.** Power BI is the largest BI install base and is absent from Ossie membership and converters. Tableau is also missing from ktx's live connectors. Leading with **Power BI and Tableau semantic fidelity** (DAX bodies, calc formulas, LODs, relationship cardinality and filter direction, hierarchies, calculation groups, RLS notes) is defensible, because catalogs only capture these for lineage.
2. **Compile, don't serve.** Produce deterministic, diffable, offline **markdown files**, with no runtime, no credentials at agent time, and the ability to live in a repo next to `AGENTS.md`. Vendor MCP servers and catalogs are live APIs. ktx is closest but bundles a query engine and wiki curation.
3. **Token-budgeted progressive disclosure as the core feature.** An index, then per-domain files, then per-entity detail, with hard size budgets. This is backed by the evidence doc: a 4 KB markdown file gave +17 to 23 pp, and an 8 KB index beat skills in Vercel's evals. Nobody markets "smallest correct context" as the product.
4. **Translate BI expressions into plain-language definitions and portable SQL hints.** DAX and Tableau calcs are not executable by an agent writing SQL. Emit each measure with (a) a plain-English definition, (b) its original expression, and (c) a best-effort SQL equivalent with a confidence flag. No catalog does (c).
5. **Ossie-native interchange.** Make the normalized schema Ossie-compatible (datasets, fields, relationships, metrics, `ai_context`) with documented `custom_extensions` for BI-specific constructs. Contribute **Power BI, Tableau, and Metabase → Ossie converters** upstream for distribution and credibility. This also acts as a hedge: if Ossie wins, we are the BI on-ramp.
6. **Harvest existing AI hints.** Pull Power BI AI instructions, AI data schemas, verified answers, and LSDL synonyms, along with Tableau and Metabase descriptions and glossary, and carry them into `ai_context`. Today these are trapped inside each vendor's Copilot.
7. **Usage-weighted pruning.** Use report and dashboard usage (which measures appear on certified or popular dashboards) to rank and trim context. Catalogs have this signal but do not use it to shape LLM context.
8. **Conflict detection across tools.** Flag when "Revenue" is defined differently in Power BI and Metabase, which is a real pain point. ktx does reconciliation, so we would need to beat it on BI coverage.

**Main risks:**
- Microsoft and Salesforce make their in-tool MCP and "prep for AI" good enough.
- Catalogs (Atlan, DataHub, OpenMetadata 2.0) add a "generate agent context files" export.
- ktx adds Power BI and Tableau.
- Ossie converters land from vendors themselves.

Speed on Power BI and Tableau depth plus an OSS distribution is the main mitigation.
