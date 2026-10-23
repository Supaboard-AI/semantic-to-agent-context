# Competitor deep dive: ktx by Kaelio

**Date:** 2026-10-13
**Subject:** [Kaelio/ktx](https://github.com/Kaelio/ktx) (Apache 2.0), [kaelio.com](https://www.kaelio.com/), docs at [docs.kaelio.com/ktx](https://docs.kaelio.com/ktx/docs/)
**Code read at:** `main` @ [`49a4ae6`](https://github.com/Kaelio/ktx/commit/49a4ae6f5b28c904da921afc0ee72da6db7ac202) (2026-07-07, release v0.16.0). It was cloned read-only. Nothing was installed, built or run.
**Companion docs:** [viability.md](../../viability.md), [landscape-and-prior-art.md §3.4](../landscape-and-prior-art.md), [llm-context-evidence.md](../llm-context-evidence.md)

**How to read the evidence tags.**
- **[V]** means verified: I read it in the code, in docs at that commit, through the GitHub or HN API, or on a vendor page.
- **[I]** means inference: my reading of that evidence.
- **[C]** means a vendor or third-party claim that I did not independently check.

Code links use the pinned commit, so `B` = `https://github.com/Kaelio/ktx/blob/49a4ae6`.

---

## 1. TL;DR

- **ktx is a warehouse-first, LLM-authored context layer, not a BI-semantics compiler.**
  - [V] It introspects a SQL warehouse, then runs **LLM agent loops** that read staged BI/dbt/Notion evidence and *write* semantic-layer YAML and wiki Markdown.
  - [V] It serves that output through retrieval (12 MCP tools, hybrid lexical plus embedding search) and a Python SQL compiler.
  - [V] The README says to skip ktx if "you don't have a SQL warehouse" ([README L101-103](https://github.com/Kaelio/ktx/blob/49a4ae6/README.md#L101-L103)).
- **BI coverage is shallow and lossy by design.**
  - [V] Looker, LookML, Metabase and Sigma exist. Power BI has **no code at all**, only an open "help wanted, hoodie reward" issue ([#167](https://github.com/Kaelio/ktx/issues/167)).
  - [V] Tableau is an **unmerged, wiki-only** community PR from 2026-07-05 ([#344](https://github.com/Kaelio/ktx/pull/344)).
  - [V] BI semantics survive only when they map onto a warehouse table and can be rewritten as SQL. Everything else becomes LLM-written wiki prose.
  - [V] Sigma aggregations and joins are dropped deterministically ([sigma/project.ts L104-108, L127-128](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/sigma/project.ts#L104-L128)).
- **Nondeterministic and slow.**
  - [V] An LLM plus embeddings is mandatory for ingest ([building-context.mdx L39](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/building-context.mdx#L39)).
  - [V] Users report 19 to 27 minutes per ingest, and a maintainer says "99% of the latency is LLM calls" ([Show HN](https://news.ycombinator.com/item?id=48309986); [pipeline2insights](https://pipeline2insights.substack.com/p/ktx-the-open-source-context-layer-for-data-agents)).
  - [V] A known bug makes every re-ingest **re-generate and reword all descriptions** ([#347](https://github.com/Kaelio/ktx/issues/347)).
- **There is no output token budgeting.**
  - [V] I found no size or token accounting for generated context, and no always-loaded index. Agents search on demand.
  - [V] A maintainer said "manual compression" lives in their other (commercial) product and might move to OSS ([HN](https://news.ycombinator.com/item?id=48309986)). It has not shipped.
- **Maturity signal: development on `main` has stalled.**
  - [V] The last commit to `main` was **2026-07-07** and the last release v0.16.0 was 2026-07-03, over three months ago.
  - [V] There are 55 open issues and PRs. Community PRs (Tableau, Databricks, Redshift, Trino, Hologres) sit unreviewed, and outside contributors are asking "can we please have an update?" ([#347](https://github.com/Kaelio/ktx/issues/347), [#356](https://github.com/Kaelio/ktx/pull/356)).
  - [V] Two people made 486 of 548 commits.
  - [V] Stars are still growing (1,616), but nobody is merging.
  - [I] Focus has probably shifted to ktx Cloud and Data Agent, which are paid.
- **Net:**
  - [I] ktx validates the market. Its query compiler and warehouse and tribal-knowledge ingest are **out of our scope** (see [viability.md § Scope](../../viability.md#scope)), not gaps to close.
  - [I] Its architecture is close to the opposite of our thesis: LLM-generated, retrieval-served, warehouse-anchored, no budgets.
  - [I] On Power BI and Tableau fidelity, determinism, token budgets and zero-infra output, it is not a near-term threat.
  - [I] The best move is to **differentiate and interoperate**: emit ktx-compatible YAML and wiki as one output target. Querying is a non-goal for us.

---

## 2. What ktx is

### 2.1 Architecture [V]

A pnpm plus uv monorepo ([README "Development"](https://github.com/Kaelio/ktx/blob/49a4ae6/README.md)):

| Part | Language | Role | Size |
|---|---|---|---|
| `packages/cli` (`@kaelio/ktx`) | TypeScript, Node ≥ 22 | CLI, context engine, connectors, ingest pipeline, LLM runtimes, MCP server, telemetry | ~114.5k LOC non-test TS; 474 test files |
| `python/ktx-sl` | Python (`sqlglot`, `pydantic`, `pyyaml`) | Semantic-query planner and SQL generator (join graph, fan and chasm trap handling, dialect transpile) | ~5.4k LOC |
| `python/ktx-daemon` | Python (FastAPI, pandas, `lkml`, psycopg, posthog) | Local "portable compute" daemon the CLI calls for SL queries | – |
| Local state `.ktx/` | SQLite (`better-sqlite3`) | Search indexes, stage caches, ingest transcripts, evidence | – |

- **Warehouse connectors** [V] ([`packages/cli/src/connectors`](https://github.com/Kaelio/ktx/tree/49a4ae6/packages/cli/src/connectors)): Postgres, Snowflake, BigQuery, ClickHouse, MySQL, SQL Server, SQLite, DuckDB, Athena, MongoDB.
- **Context-source adapters** [V] ([`ingest/adapters`](https://github.com/Kaelio/ktx/tree/49a4ae6/packages/cli/src/context/ingest/adapters)): dbt, dbt-descriptions, MetricFlow, LookML, Looker, Metabase, Sigma, Notion, Google Drive, historic-sql (query history), live-database.
- **LLM backends** [V] ([llm-configuration.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/llm-configuration.mdx)): Anthropic API, Vertex, AI Gateway, local Claude Code session (Claude Agent SDK), and local Codex.
  - These are split into per-role models: `triage`, `candidateExtraction`, `curator`, `reconcile`, `repair`.
  - There is no plain OpenAI API backend, no Bedrock and no local model. Those are requested in [#356](https://github.com/Kaelio/ktx/pull/356) and [#358](https://github.com/Kaelio/ktx/issues/358).
- **Embeddings** [V]: `openai` (`text-embedding-3-small`), a local `sentence-transformers` daemon, or `none` ([ktx-yaml.mdx L573-586](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/configuration/ktx-yaml.mdx#L573-L586)).

### 2.2 Data flow [V for the stages, I for the labels]

```
                 INGEST (ktx ingest, minutes per source, LLM-bound)
 ┌──────────────────────┐   Stage 1: stage raw files       ┌───────────────────────────┐
 │ Warehouse (SQL)      │──► introspect, sample, row counts ─►│ raw-sources/<conn>/...    │
 │ query history (opt)  │   + AI descriptions + embeddings  │ (.ktx/ evidence, SQLite)  │
 └──────────────────────┘   + relationship scoring          └─────────────┬─────────────┘
 ┌──────────────────────┐   deterministic API pulls:                      │
 │ Looker API / LookML  │   explores, looks, dashboards,                  │
 │ Metabase API         │   cards+resolved SQL, Sigma specs,              ▼
 │ Sigma API, dbt, MF   │   usage signals, folder trees        Stage 2/3: work units
 │ Notion, GDrive, text │                                      (triage gate on usage)
 └──────────────────────┘                                              │
                                     ┌─────────────────────────────────▼────────────┐
   (Sigma, MetricFlow only) ───────► │ deterministic project(): partial SL YAML     │
                                     └─────────────────────────────────┬────────────┘
                                                                       ▼
                       LLM agent loop per work unit (skills/*_ingest/SKILL.md):
                       read staged JSON → verify identifiers via entity_details /
                       sql_execution probes → sl_write_source / context_candidate_write
                       → sl_validate → repair
                                                                       │
                                                                       ▼
                       Stage 4: LLM reconciliation agent: merge / subsume /
                       flag contradictions (emit_conflict_resolution), write wiki
                                                                       │
                                                                       ▼
        ┌────────────────────────────────────────────────────────────────────────┐
        │ git-tracked project dir:  semantic-layer/<conn>/*.yaml  wiki/global/*.md │
        │                           wiki/user/<id>/*.md   ktx.yaml                 │
        └──────────────────────────────────┬─────────────────────────────────────┘
                                           │  indexed into .ktx/ SQLite (+ vectors)
                 SERVE                      ▼
  Agent (Claude Code / Codex / Cursor) ──MCP / CLI──► discover_data, wiki_search,
                                                     sl_read_source, sl_query ──► ktx-sl
                                                     planner (Python, sqlglot) ──► SQL
                                                     ──► read-only execution on warehouse
```

The stage names come from [`ingest/stages/`](https://github.com/Kaelio/ktx/tree/49a4ae6/packages/cli/src/context/ingest/stages): `stage-1-stage-raw-files.ts`, `stage-3-work-units.ts` and `stage-4-reconciliation.ts`. The reconciliation agent runs through `agentRunner.runLoop` at [stage-4-reconciliation.ts L35](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/stages/stage-4-reconciliation.ts#L35).

### 2.3 Output artifacts [V]

Project layout ([README "Project Layout"](https://github.com/Kaelio/ktx/blob/49a4ae6/README.md)):

```text
ktx.yaml  semantic-layer/<connection-id>/*.yaml  wiki/global/*.md  wiki/user/<user-id>/*.md
raw-sources/<connection-id>/   .ktx/ (local state, secrets, SQLite indexes, transcripts; git-ignored)
```

**Semantic-layer YAML.** This is the real example shipped in the repo, [`examples/local-warehouse/semantic-layer/warehouse/orders.yaml`](https://github.com/Kaelio/ktx/blob/49a4ae6/examples/local-warehouse/semantic-layer/warehouse/orders.yaml):

```yaml
name: orders
table: public.orders
descriptions:
  user: Orders placed through the storefront.
grain:
  - id
columns:
  - name: id
    type: number
  - name: status
    type: string
  - name: amount
    type: number
measures:
  - name: order_count
    expr: count(*)
  - name: total_revenue
    expr: sum(amount)
joins: []
```

The schema is [`sl/schemas.ts`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/sl/schemas.ts), mirrored in Python at `python/ktx-sl/semantic_layer/models.py`.
- A source has `name` and `table` **or** `sql`, plus `grain` (required), `columns` (required, each with `type` ∈ `string|number|time|boolean`, `role` ∈ `time|default`, `visibility` ∈ `public|internal|hidden`, and an optional `expr`), `joins` (`to`, `on`, `relationship` ∈ `many_to_one|one_to_many|one_to_one`), `measures` (`name`, SQL `expr`, `filter`, `segments`), `segments`, `tags`, `freshness` and `usage`.
- The vocabularies are at [L8-11](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/sl/schemas.ts#L8-L11) and the standalone source at [L129-152](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/sl/schemas.ts#L129-L152).
- `descriptions` is a free map keyed by origin, such as `user`, `db`, `ai` or `dbt` ([L27](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/sl/schemas.ts#L27)).
- **Overlay** sources can add measures, joins and descriptions on top of introspected tables.

**Wiki Markdown.** Real file: [`examples/local-warehouse/wiki/global/revenue.md`](https://github.com/Kaelio/ktx/blob/49a4ae6/examples/local-warehouse/wiki/global/revenue.md).

```markdown
---
summary: Paid order value after refunds
tags:
  - finance
  - orders
refs: []
sl_refs:
  - warehouse.orders
usage_mode: auto
---

Revenue is paid order amount after refund adjustments.

Use `orders.total_revenue` for recognized order value and `orders.order_count`
for paid order volume.
```

The packaged "Orbit" demo shows what the LLM writes at scale: 46 SL sources and 28 wiki pages generated from 8 tables, 3 dbt models, 5 explores, 2 dashboards and 8 Notion pages. Sources: [`assets/demo/orbit/manifest.json`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/assets/demo/orbit/manifest.json) and [`orbit-customer-health-risk-definition.md`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/assets/demo/orbit/wiki/global/orbit-customer-health-risk-definition.md). A provenance link file maps wiki pages to sources with a `confidence` field ([`links/provenance.json`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/assets/demo/orbit/links/provenance.json)).

**Agent integration files.** `ktx setup --agents` writes `.claude/skills/ktx/SKILL.md`, `.agents/skills/ktx/SKILL.md`, `.cursor/rules/ktx.mdc` and `.opencode/commands/ktx.md` ([serving-agents.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/serving-agents.mdx)). These are **static usage instructions**, about 12.8 KB for the repo skill ([`skills/ktx/SKILL.md`](https://github.com/Kaelio/ktx/blob/49a4ae6/skills/ktx/SKILL.md)). They carry no project data.

---

## 3. Feature inventory

| # | Capability | Status | Evidence |
|---|---|---|---|
| 1 | Warehouse introspection (10 engines), sampling, column stats | Shipped [V] | [`connectors/`](https://github.com/Kaelio/ktx/tree/49a4ae6/packages/cli/src/connectors); [primary-sources.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/integrations/primary-sources.mdx) |
| 2 | AI-generated table and column descriptions, embeddings, relationship (FK) inference | Shipped, LLM-required [V] | [building-context.mdx L27-39](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/building-context.mdx#L27-L39) |
| 3 | Query-history mining (PG, BigQuery, Snowflake): common joins and filters | Shipped [V] | same doc, "Query history" |
| 4 | dbt (schema.yml, tests → constraints, enums, joins) | Shipped [V] | [context-sources.mdx "dbt"](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/integrations/context-sources.mdx) |
| 5 | MetricFlow (semantic models, metrics) with deterministic `project()` | Shipped [V] | [`metricflow.adapter.ts` L65](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/metricflow/metricflow.adapter.ts#L65) |
| 6 | LookML from Git: views, explores, joins, `extends`, `include` globbing | Shipped, LLM writes SL [V] | [`lookml/graph.ts`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/lookml/graph.ts); no refinement or Liquid handling found (grep) |
| 7 | Looker API: explores (fields with `sql`, joins, `sql_on`), dashboards, Looks, folders, users, **usage signals** (30-day query counts, unique users, schedules, favorites) | Shipped [V] | [`looker/types.ts` L152-200](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/looker/types.ts#L152-L200) |
| 8 | Metabase API: collections, cards (questions, models, metrics), **MBQL compiled to SQL via `/api/dataset/native`**, snippets, template tags, result metadata | Shipped [V] | [`metabase/client.ts` L368-401](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/metabase/client.ts#L368-L401) |
| 9 | Sigma: data-model specs, workbook metadata; columns only (no measures, no joins) | Shipped 2026-06-30 [V] | [`sigma/project.ts` L104-128](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/sigma/project.ts#L104-L128); [#327](https://github.com/Kaelio/ktx/issues/327) |
| 10 | Tableau | **Not merged**; PR is wiki-only [V] | [#166](https://github.com/Kaelio/ktx/issues/166), [PR #344](https://github.com/Kaelio/ktx/pull/344) |
| 11 | Power BI | **Not started in repo** [V] | [#167](https://github.com/Kaelio/ktx/issues/167); `grep -ri powerbi` finds nothing in the code |
| 12 | Notion, Google Drive, free text and files → wiki | Shipped [V] | context-sources.mdx; [building-context.mdx "Text ingest"](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/building-context.mdx) |
| 13 | Cross-source dedupe and contradiction flagging | Shipped, **LLM-judged** [V] | [`emit-conflict-resolution.tool.ts`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/tools/emit-conflict-resolution.tool.ts) (kinds `structural_duplicate`, `near_duplicate`, `definitional_contradiction`, `re_ingest_change`) |
| 14 | Semantic query compiler: join graph, Dijkstra path, fan and chasm trap handling, WHERE/HAVING split, `sqlglot` transpile | Shipped [V] | [semantic-layer-internals.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/concepts/semantic-layer-internals.mdx); [`engine.py`](https://github.com/Kaelio/ktx/blob/49a4ae6/python/ktx-sl/semantic_layer/engine.py) |
| 15 | MCP server, 12 tools: `connection_list`, `discover_data`, `wiki_search`, `wiki_read`, `entity_details`, `dictionary_search`, `sl_read_source`, `sl_query`, `sql_execution`, `sql_dialect_notes`, `memory_ingest`, `memory_ingest_status` | Shipped [V] | [`mcp/context-tools.ts` L46-57](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/mcp/context-tools.ts#L46-L57) |
| 16 | Read-only SQL execution with row caps (≤ 10k, default 1k) | Shipped [V] | [context-tools.ts L213](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/mcp/context-tools.ts#L213) |
| 17 | `query_policy: semantic-layer-only` (agents may only query SL measures) | Shipped v0.16 [V] | [ktx-yaml.mdx L222-234](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/configuration/ktx-yaml.mdx#L222-L234) |
| 18 | Git review loop: the project dir is its own repo; seven diff action labels; transcripts | Shipped [V] | [reviewing-context.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/reviewing-context.mdx) |
| 19 | Incremental sync: Looker cursors, Metabase changed collections, stage hashes | Shipped but buggy [V] | [`looker/types.ts` L10-13](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/looker/types.ts#L10-L13); [#347](https://github.com/Kaelio/ktx/issues/347), [#348](https://github.com/Kaelio/ktx/issues/348), [#363](https://github.com/Kaelio/ktx/issues/363) |
| 20 | Agent installers (Claude Code, Codex, Cursor, OpenCode, universal) | Shipped [V] | serving-agents.mdx |
| 21 | Output token or size budgeting, always-loaded index | **Absent** [V] | grep for `budget\|countTokens\|tiktoken\|maxChars` finds only LLM step budgets and a 12 KB diff-truncation constant ([git.service.ts L466](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/core/git.service.ts#L466)) |
| 22 | Ossie / OSI import or export | **Absent**, under discussion [V] | [#359](https://github.com/Kaelio/ktx/issues/359) |
| 23 | Telemetry (PostHog, opt-out, GeoIP enabled, `$exception` reports) | Shipped [V] | [telemetry.mdx L8-12](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/community/telemetry.mdx#L8-L12); [`telemetry/emitter.ts` L33-57](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/telemetry/emitter.ts#L33-L57) |
| 24 | Benchmark | Spider 2.0-Lite **#3, 73.67** today [V]; marketed as "#1" [C] | [spider2-sql.github.io](https://spider2-sql.github.io/); [kaelio.com](https://www.kaelio.com/) |

---

## 4. Limitations

Severity is how much it matters **to a customer whose semantics live in BI tools**, which is our target. "Fundamental" means it follows from ktx's architecture or thesis. "Not built yet" means it could be added without redesign.

### L1. BI coverage depth: no Power BI, no Tableau. **Severity: High. Not built yet, but slow.**
- [V] Power BI has zero code. The issue is labelled "help wanted, reward:tier-3 (hoodie)". The maintainer said "we don't have a testing instance" and asked the contributor to supply their own tenant ([#167 comments, 2026-07-04](https://github.com/Kaelio/ktx/issues/167)).
- [V] The Tableau PR has been open since 2026-07-05 with no maintainer review. It is **wiki-only**: the SL projection was deferred.
  - Its GraphQL query reads published data sources' `fields { description ... on CalculatedField { formula dataType role } }`, `upstreamTables` and workbook names.
  - It reads **no relationships or joins, no parameters, no embedded data sources, no certification and no usage** ([PR #344 files](https://github.com/Kaelio/ktx/pull/344/files)).
- [V] Marketing shows Power BI and Tableau logos ("900+ more connectors rolling out soon") ([kaelio.com](https://www.kaelio.com/)).
- [I] The two largest BI install bases are absent after five months. The issue template's reward tier signals that Kaelio treats these as community work.

### L2. BI semantics are flattened into warehouse SQL; DAX, calc and LOD fidelity is essentially nil. **Severity: High. Fundamental.**
- [V] SL measures are SQL `expr` strings only. The schema has no field for an original BI expression, its language, format strings, hierarchies, display folders, calculation groups, RLS, many-to-many or bidirectional filters. There are only four column types ([sl/schemas.ts L8-11, L13-19](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/sl/schemas.ts#L8-L19)).
- [V] BI objects reach the SL only if they map to a physical warehouse table.
  - Looker explores need `targetTable.ok`. Otherwise the LLM must "write wiki knowledge candidates and record `emit_unmapped_fallback`" ([looker_ingest SKILL.md](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/skills/looker_ingest/SKILL.md)).
  - Typed skip reasons include `derived_table_not_supported` and `looker_template_unresolved` (Liquid) ([looker/types.ts L213-214](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/looker/types.ts#L213-L214)).
  - Metabase databases need explicit `databaseMappings` ([context-sources.mdx "Metabase"](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/integrations/context-sources.mdx)).
- [V] Sigma aggregation formulas are "skipped silently" and joins are always `[]` ([project.ts L105-108, L127](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/sigma/project.ts#L105-L127); [#327](https://github.com/Kaelio/ktx/issues/327)).
- [I] DAX measures (filter-context semantics, `CALCULATE`, time intelligence) and Tableau LODs cannot be represented faithfully in a SQL `expr`. In ktx they would at best become LLM-paraphrased wiki prose. This is the core gap we exploit: keep the **original expression** verbatim, plus a plain-English business definition, plus any SQL the semantic layer itself contains or the BI tool compiles (we don't write our own DAX→SQL translation).

### L3. Mandatory LLM: cost, latency, nondeterminism, hallucination risk. **Severity: High. Fundamental.**
- [V] "Enriched ingest needs a configured model and embeddings… connections without that configuration fail before any work starts" ([building-context.mdx L39-40](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/building-context.mdx#L39-L40)). `--skip-llm` is a hidden setup flag that "leaves LLM setup incomplete". It is not an ingest mode ([setup-commands.ts L247](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/commands/setup-commands.ts#L247)).
- [V] Only MetricFlow and Sigma have a deterministic `project()`. Looker, LookML, Metabase and dbt SL sources are written by LLM agents calling `sl_write_source`. Wiki pages are written by the Stage 4 LLM reconciler (looker_ingest SKILL.md L19, L192).
- [V] **Latency:**
  - ~19 minutes for ~20 Postgres tables (HN user `zzorphcreator`).
  - "99% of the latency is LLM calls" (maintainer `andreybavt`).
  - ~27 minutes for the 4-source demo ([pipeline2insights](https://pipeline2insights.substack.com/p/ktx-the-open-source-context-layer-for-data-agents)).
- [V] **Cost and nondeterminism:** [#347](https://github.com/Kaelio/ktx/issues/347) shows a timestamp in the cache key, so every re-ingest re-sends every table to the LLM, and descriptions come back **reworded**. On Claude Pro/Max this "exhausts the window", and rate-limited tables are left with empty descriptions ([#363](https://github.com/Kaelio/ktx/issues/363)). The fix PR [#352](https://github.com/Kaelio/ktx/pull/352) is unmerged.
- [V] **Hallucination guardrails exist but are themselves LLM-driven.** Skills instruct an "Identifier Verification Protocol" with live `sql_execution` probes and `[unverified]` markers (looker_ingest SKILL.md). Temperature is 0 where the AI SDK is used ([ai-sdk-runtime.ts L232](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/llm/ai-sdk-runtime.ts#L232)), but Claude Code and Codex backends do not expose that.
- [I] This is exactly the pattern our evidence warns against: LLM-generated AGENTS.md files cut task success by about 3% and raise cost by more than 20% ([llm-context-evidence.md §3.3](../llm-context-evidence.md)). Diffs are noisy, which undercuts ktx's own "review in git" story.

### L4. No size or token budgeting; retrieval-only serving. **Severity: Medium-High. Fundamental-ish.**
- [V] I found no token accounting or size caps on generated YAML or wiki, and no always-loaded summary or index of the domain. Agents must call `discover_data` and `wiki_search`, which use hybrid lexical plus embedding search fused with RRF, per the [HN maintainer reply](https://news.ycombinator.com/item?id=48309986). The only response trimming is on MCP query payloads (commit "trim MCP query response payloads", #240).
- [V] "We don't have a manual compression yet, it's part of our other product… expect it to come out in the next releases". That was 2026-05-28, and it had not shipped by 2026-10-13 ([HN](https://news.ycombinator.com/item?id=48309986)).
- [V] Volume can grow fast: 46 SL sources and 28 wiki pages from a toy demo (Orbit manifest).
- [I] Without an index, an agent that doesn't call the tools sees nothing. Agents that do call them pay several tool round-trips. Vercel's eval found an 8 KB passive index beat on-demand skills, 100% vs 79% ([llm-context-evidence.md §3.3](../llm-context-evidence.md)).

### L5. Heavy runtime infrastructure. **Severity: Medium. Fundamental.**
- [V] It needs Node ≥ 22 plus a uv-provisioned Python runtime (ktx-daemon with FastAPI, pandas, numpy and psycopg). The CLI has 42 npm dependencies, including Snowflake, BigQuery, Mongo, DuckDB and both Claude and Codex SDKs ([package.json](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/package.json)).
- [V] It also needs a SQLite index, an optional local embeddings daemon, an LLM credential, and **live warehouse credentials**.
- [V] An MCP daemon (`ktx mcp start`) must be running for agents ([README](https://github.com/Kaelio/ktx/blob/49a4ae6/README.md)).
- [V] Install and runtime bugs are open: daemon `ECONNREFUSED` ([#338](https://github.com/Kaelio/ktx/issues/338)), Ctrl-C can't interrupt ingest ([#361](https://github.com/Kaelio/ktx/issues/361)), Windows smoke failures ([#219](https://github.com/Kaelio/ktx/issues/219)), uv choking on a host `pyproject.toml` ([#355](https://github.com/Kaelio/ktx/issues/355)).
- [I] This works for a data engineer's laptop. It is awkward in CI, for air-gapped or regulated tenants, and for "just give my agent a file".

### L6. A warehouse connection is required; BI-only users are second-class. **Severity: Medium-High. Fundamental.**
- [V] "Skip ktx if you don't have a SQL warehouse" ([README L101-103](https://github.com/Kaelio/ktx/blob/49a4ae6/README.md#L101-L103)). BI content that does not map to a ktx warehouse connection becomes wiki-only (L2).
- [I] Many Power BI shops use Import mode over Excel, SharePoint or dataflows. There, the *semantic model is the system of record* and no queryable SQL warehouse exists. ktx's model doesn't fit them.

### L7. Multi-tool conflicts are resolved by an LLM, not by rules. **Severity: Medium. Partly fundamental.**
- [V] A reconciler LLM labels contradictions with `emit_conflict_resolution`, using `flaggedForHuman` optionally ([tool source](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/tools/emit-conflict-resolution.tool.ts)). Conflict records go to `.ktx/ingest-report.json`, which is local and not committed ([reviewing-context.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/reviewing-context.mdx)).
- [V] The precedence between overlapping sources is prompt text. Example: "treat the unprefixed file-adapter source as canonical" (looker_ingest SKILL.md L202).
- [I] Detection is not reproducible or auditable. The same inputs can yield different merges, and conflicts are not visible in the committed artifact.

### L8. Permissions and onboarding friction. **Severity: Medium. Partly fundamental.**
- [V] Looker needs API client credentials; LookML needs repo access. Metabase needs an admin-generated API key plus a manual DB-ID → connection mapping. Every BI source must be mapped to a warehouse connection with its own credentials ([context-sources.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/integrations/context-sources.mdx)).
- [V] The Postgres FK introspection bug returns no foreign keys unless the ktx role owns the tables ([#362](https://github.com/Kaelio/ktx/issues/362)).
- [V] Setup's non-interactive flags are "intentionally hidden from `--help`" ([skills/ktx/SKILL.md](https://github.com/Kaelio/ktx/blob/49a4ae6/skills/ktx/SKILL.md)).
- [I] Apart from LookML, dbt and MetricFlow, which read Git or a file, there is **no offline file input for BI**: no Metabase serialization, no PBIP or TMDL, no `.tdsx`.

### L9. Licensing and open-core limits. **Severity: Low-Medium. By design.**
- [V] The core is Apache 2.0 ([LICENSE](https://github.com/Kaelio/ktx/blob/49a4ae6/LICENSE)).
- [V] The pricing page gates these to ktx Cloud or Data Agent: multi-user workspace, **review and approval workflows**, SSO, audit logs, hosted runtime and "managed ingestion and modeling" ([kaelio.com/pricing](https://www.kaelio.com/pricing)).
- [V] Context "compression" is in the "other product" (HN).
- [I] The OSS edition is a single-user local tool. The team features enterprises need, and possibly the budget/compression feature, are commercial. That makes it less likely ktx OSS will ever compete on compact context.

### L10. Telemetry on by default. **Severity: Low-Medium for enterprise.**
- [V] Telemetry is opt-out PostHog, including from agent-launched MCP servers. GeoIP enrichment is on (`disableGeoip: false`). `$exception` reports "can include… raw error messages, which may contain local file paths or the local username" ([telemetry.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/community/telemetry.mdx); [emitter.ts L57](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/telemetry/emitter.ts#L57)).
- [V] The data path itself is local, but schema evidence is sent to the configured LLM provider (README FAQ).

### L11. Maturity: stalled `main`, bus factor of 2. **Severity: High as a signal, Medium as a product risk.**
- [V] **Commits:**
  - `andreybavt` has 352 and `luca-martial` 134, out of 548 including bots; the next human has 4 ([contributors API](https://api.github.com/repos/Kaelio/ktx/contributors)).
  - The YC page lists a team of 8 ([YC](https://www.ycombinator.com/companies/kaelio)).
- [V] **Cadence:** 21 releases from 2026-05-16 to 2026-07-03, about 3 a week. Then nothing. The last `main` commit was 2026-07-07.
- [V] **Unattended work:**
  - 23 open community PRs, including Tableau #344, Databricks #325, Redshift #304, Trino #322, Hologres #356 and three bug fixes from September.
  - Maintainer messages after early July: one "I'm AFK this week" (07-20) and one closed CI PR (09-02) ([issue comments API](https://api.github.com/repos/Kaelio/ktx/issues/comments)).
- [V] **Adoption:** 1,616 stars, 105 forks, still about +1 star a day in October (events API). Show HN got 93 points and 37 comments on 2026-05-28 ([HN](https://news.ycombinator.com/item?id=48309986)).
- [V] **Tests:** Codecov reports **67.65%** line coverage. BI adapter tests use mocked HTTP and fixtures (Looker 17, Metabase 16, Sigma 7 test files). The maintainers have no Power BI or Tableau test instance (#166, #167).
- [I] Most likely the team moved to ktx Cloud and Data Agent, or is building privately. The OSS may resume in bursts. Treat it as **alive but not merging**.

### L12. Semantic-query compiler gaps. **Severity: Low for us, since we don't compete here.**
- [V] `count(*)` is rejected because it "does not reference any source". This is "the single most common semantic-query rejection across anonymous usage telemetry" ([#336](https://github.com/Kaelio/ktx/issues/336)).
- [V] Column and grain names containing `.` are rejected, which blocks Snowflake users ([#337](https://github.com/Kaelio/ktx/issues/337)).
- [V] SQL is generated Postgres-shaped and then transpiled with `sqlglot` ([semantic-layer-internals.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/concepts/semantic-layer-internals.mdx)), so dialect edge cases follow ([#311](https://github.com/Kaelio/ktx/pull/311) SQL Server CTE fix, #340 week-grain fix).

### L13. LLM vendor lock-in. **Severity: Low-Medium.**
- [V] It supports Anthropic models, via API, Vertex, gateway or Claude Code, and Codex. There is no OpenAI API, Bedrock, Azure OpenAI or local model ([llm-configuration.mdx](https://github.com/Kaelio/ktx/blob/49a4ae6/docs-site/content/docs/guides/llm-configuration.mdx); [#358](https://github.com/Kaelio/ktx/issues/358); [#356](https://github.com/Kaelio/ktx/pull/356) unmerged).
- [I] Azure-only Power BI shops, our core target, often can't send schemas to Anthropic.

### L14. Metabase extraction gaps. **Severity: Low-Medium.**
- [V] The adapter reads collections and cards (question, model, metric) with resolved SQL and result metadata. It does **not** call segments, legacy metrics, the v59 Library "measures", glossary, or `/api/table/:id/query_metadata` curated descriptions. grep finds no such endpoints in [`metabase/client.ts`](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/metabase/client.ts).
- [V] The client contains `createCard` and `deleteCard` (POST and DELETE `/api/card`) ([L580-600](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/metabase/client.ts#L580-L600)). [I] These look like test or verification helpers. Still, the client is not write-free, which matters to security reviewers.

---

## 5. Mitigation map

| ktx limitation | How our design avoids it | Layer | Concrete design decision |
|---|---|---|---|
| L1 No Power BI or Tableau | Lead with them; fixture-first development | Platforms | v0: PBIP/TMDL file reader, then Fabric `getDefinition`. v0.x: Tableau Metadata API **plus `.tdsx` XML** for relationships, parameters and LOD. Commit public fixture models (Contoso, AdventureWorks, Superstore) and golden outputs so contributors don't need tenants. This is the blocker ktx hit in #166 and #167. |
| L2 BI semantics flattened to SQL, DAX and LOD lost | Keep the original expression as first-class data | Normalizer | `Metric.expressions[] = {dialect: dax\|tableau_calc\|mbql\|lookml\|sigma\|sql, text, origin}`, always storing the source dialect verbatim. Add `definition_en` (deterministic template from metadata, or author description) with a `confidence` flag, and `sql {text, origin: source\|bi_compiled}` whenever the semantic layer provides it, otherwise `sql: none`. Never drop a metric because it lacks SQL. |
| L2 Sigma, Looker derived tables and Liquid skipped | Represent rather than skip | Normalizer | Store derived-table SQL and Liquid templates raw, with `flags: [templated, derived]`. Joins inferred from formulas (`Lookup()`, `RELATED()`) are emitted with `confidence` instead of being dropped. |
| L3 Mandatory LLM, nondeterministic, slow, costly | Build is a pure function of inputs | Context builder | **No LLM in the build path.** Same inputs give byte-identical outputs (sorted keys, stable IDs, no timestamps in content). Golden-file tests run in CI. Target seconds, not minutes. |
| L3 Optional AI enrichment still wanted | Isolate it | Normalizer (plugin) | Optional `enrich` step writes to a separate `ai_context` overlay file, keyed by content hash of inputs only (no wall-clock time; avoids ktx #347). Its output is marked `origin: ai` and is never mixed into source facts. It is off by default. |
| L3 Hallucinated identifiers | Emit only what the source declares | Normalizer | Every fact carries `provenance {platform, object_id, path}`. No free-text synthesis. Unknowns are explicit (`unknown`), never guessed. |
| L4 No token budgets, retrieval-only | Budgets are the product | Context builder | Enforce `INDEX.md ≤ 8 KB` and per-file caps, with token counts in `manifest.json`. **The build fails when over budget.** Usage-weighted pruning (L1 signals) and a deterministic "overflow → link to detail file" rule. |
| L4 No always-loaded summary | Passive index plus progressive disclosure | Context builder | `INDEX.md` holds the top metrics, domain list and global rules, linked to `domains/`, `entities/` and `metrics/`. An optional MCP server later just *reads the same files*. |
| L5 Heavy infra (Node, Python daemon, SQLite, embeddings) | Zero runtime | Context builder | Output is plain files. The CLI is a single package with no daemon, no DB and no embeddings. Agents need no credentials at read time. |
| L6 Warehouse required | BI model is the system of record | Normalizer | `Dataset.physical` is optional. Import-mode Power BI models are valid inputs. We never connect to a warehouse. Physical source names are kept only when the BI model reports them. |
| L7 LLM-judged conflicts, not committed | Deterministic conflict detection in the artifact | Normalizer → Context builder | Group metrics by canonical name and synonyms (glossary). Compare normalized expression ASTs or fingerprints. Write a `## Conflicts` section in the relevant domain file and a `conflicts[]` array in `manifest.json`. Rules are documented and testable. |
| L8 API creds and mapping-heavy onboarding | File-first, credential-free path | Platforms | Each connector accepts files (PBIP/TMDL, `.tdsx`/`.twb`, LookML repo, Metabase serialization YAML) **and** APIs. Least-privilege docs per platform. A `doctor` command checks permissions and completeness. |
| L9 Team and review features gated behind Cloud | Git *is* the review workflow | Context builder | Deterministic diffs make PR review meaningful. Ship a GitHub Action that rebuilds and comments the diff and token deltas. Keep the open-source scope whole and don't hold back budgets or compression. |
| L10 Opt-out telemetry, GeoIP | Privacy default | All | No telemetry, or strictly opt-in and documented. No network calls except the configured platform APIs. |
| L11 Bus factor 2, stalled merges | Be the responsive project | Process | Public fixtures, connector contract tests and a contributor guide. Merge SLAs. Platform owners for Power BI, Tableau and Metabase. |
| L12 Compiler gaps | Don't compete; export | Context builder | We don't build a query engine. Optional **ktx export target** (`semantic-layer/*.yaml` plus `wiki/*.md`) and an **Ossie export**, so ktx, Cube or MetricFlow can execute what we compile. |
| L13 LLM vendor lock-in | No LLM needed | All | Nothing in the default path calls an LLM. The optional enrich plugin is provider-agnostic. |
| L14 Metabase partial (no segments, measures, glossary) | Full Metabase semantic surface | Platforms | Read segments, measures and metrics (v59 Library), glossary, curated table and field descriptions, and models. Compile MBQL to SQL with `/api/dataset/native` (see 6.1 #1); everything else uses GET endpoints. |
| ktx #347 timestamp-in-hash | Content-addressed state | Normalizer / manifest | Hash only canonicalized content and keep `extracted_at` outside the hashed payload. Per-object hashes in `manifest.json` drive incremental rebuilds. |

---

## 6. What we should copy, and where ktx is ahead

### 6.1 Good ideas worth copying
1. **Compile MBQL to SQL through Metabase's own API** (`POST /api/dataset/native`), with snippet and template-tag inlining ([client.ts L368-401](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/metabase/client.ts#L368-L401)). It is cheap, exact, and avoids parsing MBQL ourselves. *Scope note:* this is how we obtain objective SQL for Metabase definitions. It compiles without executing anything against the warehouse.
2. **Usage signals as a pruning and triage input.** Looker's 30-day query counts, unique users, schedules and favorites are staged as first-class data ([looker/types.ts L170-200](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/looker/types.ts#L170-L200)). This matches our usage-weighted pruning idea. Use the same signal set per platform.
3. **A typed fetch report** with `skipped` and `warnings`, each carrying a `kind` enum (`unmapped_connection`, `template_unresolved`, `derived_table_not_supported`…), `retryRecommended`, and `status: success|partial` ([looker/types.ts L207-243](https://github.com/Kaelio/ktx/blob/49a4ae6/packages/cli/src/context/ingest/adapters/looker/types.ts#L207-L243)). Put this straight into our `manifest.json` warnings.
4. **Descriptions keyed by origin** (`descriptions: {db, user, dbt, ai}`). This is simple provenance that lets the builder pick or rank without losing any source.
5. **Deterministic source keys** such as `looker__<model>__<explore>`, plus a precedence rule when file and API inputs describe the same object.
6. **Cross-links between artifacts.** Wiki frontmatter `sl_refs`, `summary` and `tags`, plus a provenance link file with `relationship` and `confidence`. In our case: metric ↔ entity ↔ domain back-links in frontmatter.
7. **Diff action vocabulary** (`source_created`, `measure_added`, `join_added`, `merged`, `subsumed`, …) for the PR summary our GitHub Action would post.
8. **Agent installer targets.** Write the right file for Claude Code, Codex, Cursor and OpenCode (`.claude/skills/...`, `.cursor/rules/*.mdc`, `AGENTS.md`). This is a low-cost distribution win.
9. **A packaged demo project** (Orbit) so users see output before connecting anything. We should ship one sample per platform.
10. **`query_policy: semantic-layer-only`** as a concept: a rule in `INDEX.md` saying "use only these metrics; do not hand-roll revenue".
11. **Fan and chasm trap warnings.** We won't compile SQL, but we *can* emit relationship cardinality and a "fan-out risk" note per join in `entities/*.md`, because the data is already in BI models.

### 6.2 Where ktx goes further, and why it doesn't matter for us
These are **out of scope by decision** ([viability.md § Scope](../../viability.md#scope)). They are not gaps to close:
- **Execution:** a semantic-query compiler with join-graph planning, fan-out handling and dialect transpile, plus read-only execution.
- **Warehouse depth:** introspection of 10 engines, sampling, FK inference and query-history mining.
- **Tribal knowledge:** Notion, Google Drive and free-text ingest into a wiki, with dedupe.
- **dbt and MetricFlow ingest.**

Where ktx is genuinely ahead of us on things we *do* care about:
- **Distribution and brand:** 1.6k stars, YC, Show HN traction, a Slack community, and a Spider 2.0-Lite entry (#3, 73.67).
- **Looker** is already working end to end. Looker is our 4th platform.

---

## 7. Threat assessment

| Gap we exploit | Likelihood ktx closes it in 6–12 months | Why |
|---|---|---|
| Power BI connector | **Low–Medium** | [V] It was claimed by a contributor on 07-04 with no PR since. The maintainers have no tenant. [I] If it lands, it will follow the Looker template: API-based, warehouse-mapped, LLM-authored SL. That means weak value for Import-mode models and no DAX fidelity. |
| Tableau connector | **Medium** (wiki-only), **Low** (semantic fidelity) | [V] PR #344 exists and could be merged in a day, but it is wiki-only and has no joins or LOD handling. |
| DAX, calc and LOD fidelity in the schema | **Low** | [V] SQL-only `expr` and a warehouse-anchored design ([I] fundamental). Ossie adoption (#359) would add `dialects[]` but not DAX semantics. |
| Deterministic, LLM-free build | **Very low** | [I] It contradicts their thesis: "spend tokens once while ingesting" (maintainer, HN). |
| Token-budgeted, always-loaded compact context | **Low–Medium** | [V] "Compression" was promised from the commercial product in May and has not shipped. [I] If it arrives, it will probably be LLM summarization, possibly Cloud-only. |
| Zero-infra static output | **Low** | [I] MCP, the daemon and the SQLite index are core to their serving model. |
| Cross-tool conflict detection | **Already partial** (LLM-judged) | [V] They market "flags contradictions". We must show deterministic, committed, testable conflicts as the difference. |

**Overall:**
- [I] ktx is a **moderate strategic threat and a low near-term product threat** for a Power BI and Tableau first, budgeted-markdown tool.
- [I] The bigger risk is **narrative overlap**: "context layer for data agents" is their phrase and has SEO momentum. Buyers may assume ktx already covers BI, since the logos are on the homepage.
- [I] Position ourselves as **"the BI on-ramp"** that compiles BI semantics into agent context. Make ktx, Ossie, Cube and MetricFlow optional *consumers* of our output.

**Signals to watch**, in rough priority order:
1. Any commit to `main` or a new release after v0.16.0. That shows whether the project is dormant or bursting.
2. A merge of Tableau PR [#344](https://github.com/Kaelio/ktx/pull/344), or any PR closing Power BI [#167](https://github.com/Kaelio/ktx/issues/167). Check whether it does SL projection or stays wiki-only.
3. Shipping of "compression", a context budget, or an index or summary file in OSS. Also any `export` or `compile` command that emits static files.
4. Movement on Ossie [#359](https://github.com/Kaelio/ktx/issues/359). An Ossie import would let ktx consume *our* Ossie output, which is good for us.
5. Schema changes in `sl/schemas.ts`, for example an `original_expression`, `dialects` or `hierarchies` field.
6. Merge of the OpenAI-compatible or Bedrock backend ([#356](https://github.com/Kaelio/ktx/pull/356), [#358](https://github.com/Kaelio/ktx/issues/358)). That would widen their enterprise reach.
7. A ktx Cloud GA or pricing announcement, a funding round, or YC page job openings (currently 0) ([YC](https://www.ycombinator.com/companies/kaelio)).
8. Spider 2.0 leaderboard movement and any BI-specific benchmark from Kaelio.

---

## Appendix: sources consulted

- **Repo:** README, LICENSE, `docs-site/content/docs/**` (quickstart, building-context, reviewing-context, serving-agents, llm-configuration, semantic-layer-internals, context-sources, ktx-yaml, telemetry), `packages/cli/src/context/**`, `packages/cli/src/skills/*/SKILL.md`, `python/ktx-sl/**`, `examples/**`, `packages/cli/assets/demo/orbit/**`. All at `49a4ae6`.
- **GitHub API, retrieved 2026-10-13:** repo metadata (1,616 stars, 105 forks, 55 open, created 2026-05-10), 21 releases, contributors, 371 issues and PRs, recent comments, events.
- **Discussion:** Show HN [48309986](https://news.ycombinator.com/item?id=48309986) (93 points, 37 comments) and [48463102](https://news.ycombinator.com/item?id=48463102) (15 points). I found no Reddit threads.
- **Vendor and third party:**
  - [kaelio.com](https://www.kaelio.com/) and [pricing](https://www.kaelio.com/pricing).
  - [YC company page](https://www.ycombinator.com/companies/kaelio) ("Spring 2025", team of 8; the README badge says "P25").
  - [YC launch](https://www.ycombinator.com/launches/QYZ-kaelio-open-source-context-layer-for-data-agents).
  - [pipeline2insights review](https://pipeline2insights.substack.com/p/ktx-the-open-source-context-layer-for-data-agents). It is favourable, gives no quantitative accuracy results, and a search snippet suggests a related series is "in partnership with Kaelio" [C].
  - [Spider 2.0 leaderboard](https://spider2-sql.github.io/).
- **Unreachable:** `kaelio.com/blog/open-source-anthropic-internal-data-agent` returned 404 on 2026-10-13.
