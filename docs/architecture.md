# Architecture

**Status:** agreed direction, 2026-10-13. Implementation plans live in [plans/](./plans).

**Goal:** the project is independent, but a core objective is to plug seamlessly into **Supaboard's AI**. The generated context feeds Supaboard's agents, and the tool drives **migration from Power BI, Tableau and others to Supaboard** (ADR-9 to ADR-14; research in [supaboard-integration.md](./research/supaboard-integration.md)).

## Overview

```
platforms/power-bi ──┐
platforms/tableau  ──┼──▶ core (schema + metric IR) ◀── context-builder (budgeted markdown)
platforms/metabase ──┘                              ◀── exporters/supaboard (supaboard-context.md + dashboard prompts)
                                                    ◀── exporters (Ossie YAML, ktx, …)
```

**We ship meaning, not queries.** The output carries each metric's IR, the `ir-spec.md` that defines it, field bindings and any native queries the source already has. The consuming agent writes and runs the query at runtime, in whatever language its target needs (SQL in any dialect, MongoDB, DAX against the BI tool, …). See [ADR-8](#adr-8-ship-the-ir-and-its-spec-consuming-agents-generate-queries-at-runtime).

```
our tool (build time, deterministic)             consuming agent (runtime)
──────────────────────────────────────           ─────────────────────────────────────────
BI semantic layer → metric IR             ──▶    reads INDEX → metric file → ir-spec.md
                    + ir-spec.md                 knows the question's context
                    + field bindings             knows its target (Snowflake, Mongo, Power BI…)
                    + native queries (if any)    writes the query → runs it
```

Data flow:

```
driver.extract ─▶ driver.normalize ─▶ core.validate ─▶ core passes ─▶ context-builder / exporters
(API / files)     (raw → canonical,   (schema,         (merge, dedupe,  (INDEX, domains, entities,
                   pure, no I/O)       references)      conflicts,       metrics, glossary, ir-spec,
                                                        definitions,     manifest)
                                                        prune)
```

| Package | Owns | Depends on |
|---|---|---|
| `core` | Canonical schema (a superset of Apache Ossie), the structured metric IR and its spec, driver contracts (`PlatformDriver`, `SourceConfig`, `CoverageReport`), validation, and shared passes | nothing internal |
| `platforms/shared` | Shared driver kit: `fetch` retry, pagination and rate limiting; credential loading; the saved-sample test harness; `CoverageReport` builders | `core` |
| `platforms/<tool>` | One driver per platform, implementing the `PlatformDriver` contract: extraction (API calls and file reads), the platform's expression parser (DAX, Tableau calc, …), and mapping to the canonical schema | `core`, `platforms/shared` |
| `context-builder` | Markdown output: layout, templates, token budgets, `ir-spec.md` (only the sections a build uses), `manifest.json` | `core` |
| `exporters/supaboard` | `supaboard-context.md` (the whole context as one markdown file) and dashboard prompt files (ADR-9, ADR-11) | `core` |
| `exporters/<format>` | Other outputs from the same canonical model: Ossie YAML, ktx YAML and wiki, … | `core` |
| `cli` | The `s2ac` command (published as `semantic-to-agent-context`): config loading and the build pipeline that wires drivers, passes and outputs. The published package bundles the workspace packages with `bun build --target bun` (plain JavaScript, not a standalone executable, see ADR-7) | all of the above |

Platforms and outputs never depend on each other. Adding a platform means adding one folder that implements the driver interface.

## Driver interface

The contract lives in `core` (`core/src/driver.ts`; details in [plans/core.md §5](./plans/core.md#5-driver-contracts-driverts)). Each `platforms/<tool>` implements it, using helpers from `platforms/shared`.

```ts
interface PlatformDriver {
  platform: PlatformId
  extract(source: SourceConfig, ctx: DriverContext): Promise<RawBundle>   // API calls or file reads; returns raw platform data
  normalize(raw: RawBundle): NormalizeResult                             // pure function: raw data → canonical model, no I/O
  extractPresentation?(source: SourceConfig, ctx: DriverContext): Promise<RawBundle>   // optional: reports, pages, visuals (ADR-11)
  normalizePresentation?(raw: RawBundle, model: SemanticModel): PresentationResult    // pure; resolves visuals against the model
}

interface NormalizeResult {
  model: SemanticModel      // Ossie superset
  report: CoverageReport    // skipped or unrecognised objects, permission gaps, partial results
}
```

- `extract` and `normalize` are separate so that `normalize` can be tested offline against saved samples (TMDL folders, `.tdsx` files, Metabase JSON). The presentation half is split the same way.
- `DriverContext` is the driver's only access to the outside world: secrets (resolved from `{env}` references), `fetch`, and file reads. Tests pass fakes.
- Every driver should accept **files** as input (PBIP/TMDL, `.tdsx`, LookML repos, Metabase YAML) as well as live APIs.
- `CoverageReport` makes data loss visible instead of silent. That covers Tableau partial results, measures that couldn't be mapped to the IR, and objects hidden by permissions. It is written into `manifest.json`.

## Core passes (platform-independent)

These run on the canonical model after the drivers and before the outputs. They must not be duplicated in the drivers.

| Pass | What it does |
|---|---|
| Merge | Combine models from several sources into one context |
| Dedupe | Collapse near-identical metrics (time-intelligence variants become one base metric with `variants: LY, YTD, MoM`) |
| Conflicts | Flag the same business term defined differently across tools (e.g. "Revenue" in Power BI vs Metabase) |
| Definitions | Write plain-English definitions from the metric IR using deterministic templates; author descriptions take precedence |
| Prune | Rank and trim by usage and certification, using signals the drivers report; the policy is shared |

Token budgeting belongs to `context-builder`, because it concerns the output.

---

## Decisions

### ADR-1: Normalization lives in platform drivers, not a standalone normalizer
- **Context:** a central normalizer would have to understand every platform's raw shape and would grow into one large `switch (platform)`.
- **Decision:** each platform driver maps its raw data to the canonical schema. The canonical schema lives in `core`, not inside `context-builder`, so that drivers don't depend on the markdown renderer and other exporters can share it. Platform-independent work stays in `core` passes (above).
- **Consequences:**
  - Platform knowledge is in one folder per platform.
  - New outputs (Ossie, ktx) are cheap to add.
  - Shared rules have exactly one implementation.

### ADR-2: Canonical schema is a superset of Apache Ossie
- **Context:** Ossie (formerly OSI) defines datasets, fields, relationships, metrics and `ai_context`. It lacks BI-specific constructs. See [landscape §2.1](./research/landscape-and-prior-art.md).
- **Decision:** use Ossie's core entities, and add hierarchies, display folders, usage, certification, ownership, verified queries, named filters and segments, RLS notes, original expressions and the metric IR. Keep a lossless Ossie export (extensions go through `custom_extensions`).

### ADR-3: Metrics carry a definition, source native query, the original expression, and a structured IR
- **Context:** plain-English definitions are read differently by different agents; a query is objective. DAX and Tableau calcs depend on the query context they run in, so they can't be translated to a query reliably at build time. Semantic layers may sit on SQL or NoSQL stores.
- **Decision:** each metric carries:
  - `definition_en`: a deterministic template from the IR, or the author's description;
  - `native_query {language: sql|mongodb|…, dialect, text, origin: source|bi_compiled}`: kept verbatim when the semantic layer has it, otherwise `native_query: none`. Sources include LookML `sql:`, Metabase native questions (SQL or MongoDB pipelines) and MBQL compiled by Metabase, Tableau custom SQL, and native SQL in Power BI M partitions. **We never derive our own query;**
  - `expressions[]`: the original expression verbatim, tagged with its dialect;
  - `ir`: the structured metric IR. It is aligned with MetricFlow metric types (simple, ratio, cumulative, derived) plus explicit filter-context, grain and time-intelligence fields, and `op: opaque` for anything not understood.
- **Pipeline:** `DAX / Tableau calc → AST → metric IR` at build time. The IR is the primary objective artifact. Query generation happens at runtime in the consuming agent ([ADR-8](#adr-8-ship-the-ir-and-its-spec-consuming-agents-generate-queries-at-runtime)).
- **IR rules:**
  - The IR is **target-neutral**. Filters are structured predicates (`{field, op, value}`, `and`/`or`/`not`), not SQL strings, and aggregations have neutral names (`count_distinct`, `percentile`).
  - Fields are logical (`sales.amount`) and bind to physical locations through a separate binding that supports nested document paths.
- **Example IR:**
  ```yaml
  metric: pct_of_total_sales
  op: divide
  numerator:   { agg: sum, column: sales.amount }
  denominator: { agg: sum, column: sales.amount, context: { remove_filters: [product], keep: others } }
  ```

### ADR-4: We write our own DAX parser
- **Context:** there is no mature open-source DAX parser. The candidates are lexers only, unlicensed hobby projects, or unrelated libraries. See [research/dax-parsers.md](./research/dax-parsers.md).
- **Decision:**
  - Build our own parser in `platforms/power-bi`: a hand-written TypeScript lexer, plus a recursive-descent/Pratt parser.
  - Port the keyword and function list from Tabular Editor 2's MIT ANTLR lexer grammar instead of depending on the ANTLR runtime (see [ADR-7](#adr-7-typescript-on-bun)).
  - Write detailed test cases for every DAX construct: operators and precedence, all reference forms, `VAR`/`RETURN`, table constructors, every function family, comments, and case-insensitivity.
  - Use real measures from Microsoft sample models as regression fixtures.
  - Rule: every measure must **parse** even when it can't be mapped to the IR.
- Tableau calcs get their own parser in `platforms/tableau`, built the same way.

### ADR-5: Scope is the semantic layer only (amended by ADR-12)
- **Decision:** we don't execute queries, connect to or introspect warehouses, or ingest dbt, Notion or docs. ADR-12 extends what we read from BI tools to connection, report and security metadata. See [viability.md § Scope](./viability.md#scope).
- **Testing exception:** the benchmark may run agent-generated queries against sample data (e.g. DuckDB, a local MongoDB) to measure IR→query accuracy. The product never does this.

### ADR-6: Output is deterministic and LLM-free
- **Decision:** the build path uses no LLM. The same input produces byte-identical output. Per-file token budgets fail the build when exceeded.
- **Optional:** LLM enrichment, if added, lives in a separate overlay keyed by content hash.
- See [ktx.md](./research/competitors/ktx.md) for the failure modes this avoids.

### ADR-7: TypeScript on Bun
- **Decision:**
  - Everything is written in TypeScript and runs on [Bun](https://bun.sh).
  - **No standalone executables for now** (`bun build --compile`). Revisit when distribution needs are clearer.
  - **No bytecode compilation (`--bytecode`).** It only shortens cold start, not run time, and our run time is dominated by API and file I/O and by parser speed. It is not worth the extra build complexity.
- **Consequences:**
  - **Small dependency footprint.** Prefer Bun built-ins (`fetch`, `Bun.file`, `bun:test`) and avoid heavy runtime dependencies. The DAX and Tableau parsers are hand-written in TypeScript rather than ANTLR-generated, so there is no runtime parser library.
  - **Tests** use `bun test`. The DAX test matrix and the saved-sample tests for each driver run there.
  - **No vendor SDKs.** Drivers call the REST/GraphQL APIs directly with `fetch` instead of using vendor SDKs, so they don't depend on Node-only or .NET/Python-only packages (e.g. TOM, sempy, tableaudocumentapi). XMLA/TOM-based extraction is therefore out; Fabric REST `getDefinition` and TMDL files are unaffected.
  - **Distribution:** an npm package, run with `bunx`. An MCP server, if added later, ships in the same package.
  - **Fits Supaboard:** its live backend is Go, with Bun/TypeScript sidecars (including the mem1 memory/knowledge service). A future migration service can run as a Bun sidecar with no language bridge.

### ADR-9: `exporters/supaboard`: a versioned bundle and a loader
> **Superseded 2026-11-06:** we don't connect to Supaboard. `s2ac build` with the `supaboard` profile writes the whole context as one markdown file, `supaboard-context.md`, which is given to Supaboard as is. The bundle, `bindings.yaml` and the loader below were built, then removed ([plans/supaboard.md](./plans/supaboard.md)). Kept for the reasoning.

- **Context:**
  - A Supaboard agent stores context in typed fields: overview, domain, rules, per-table docs (`table_config`), verified queries, knowledge, skills and evals.
  - Overview, rules and verified queries are pinned into every system prompt; the rest is fetched on demand.
  - Our markdown tree can't be ingested as files. The MCP tool `supaboard_teach_agent` can't write table docs or verified queries.
- **Decision:**
  - `exporters/supaboard` writes `supaboard-bundle.json`, a versioned schema containing:
    - `agent{overview, domain[], rules[]}`;
    - `table_docs[]`;
    - `verified_queries[]`, from bound source native queries only, ranked by usage;
    - `knowledge_docs[]`;
    - `skills[]`, with the IR spec **inlined in the body** (`read_skill` never shows markdown reference files to the model);
    - `evals[]`;
    - `datasources[]` (ADR-10);
    - `dashboards[]`, pointing to prompt files (ADR-11);
    - `report{coverage, blockers}`.
  - `supaboard-load` applies the bundle through Supaboard's internal REST API, using a workspace API key exchanged for a JWT. It loads **context only**: dashboards go through prompts. It supports `--dry-run`, diffs against manifest hashes so re-imports are idempotent, and never deletes user-authored content.
- **Budget:** the pinned block (overview + rules + verified queries) has its own token budget (default 8 KB, ≤ 10 rules).
- **Consequences:**
  - The canonical JSON is the contract; markdown and the Supaboard bundle are two renderings of it.
  - The loader is the only code coupled to Supaboard. It targets an undocumented API, so it is pinned to a tested Supaboard version.

### ADR-10: Data sources and physical bindings are first-class
- **Context:** Supaboard agents query live data sources, so every migrated metric and table must resolve to a Supaboard data source.
- **Decision:**
  - `core` gains `datasources[]`: `{id, kind: postgres|snowflake|mongodb|…|unknown, host, database, schema, mode: direct|import|extract|live}`. **No secrets are ever stored.**
  - Every entity and field gets `binding{datasource, database, schema, table, column | path}`, with `status: bound | inferred | unbound | bi_only`.
  - Users supply `bindings.yaml`, which maps BI data sources to Supaboard data sources (`resource_ul`) and renames schemas. *(Removed with the loader on 2026-11-06; bindings in the model stay.)*
  - The coverage report lists **migration blockers**: Import-mode tables, calculated tables, Power Query (M) transforms, extracts.
- **Consequence:** for the Supaboard target, complete bindings (ADR-8 mitigation 3) become a build gate, with a configurable failure threshold.

### ADR-11: Dashboards migrate as prompts built by Supaboard's AI
- **Context:**
  - Supaboard's agent already builds dashboards itself: it writes and runs a query, then calls `create_dashboard` / add widget.
  - Building dashboards through the API would couple us to an undocumented API and a 38-type chart mapping, and would mean writing queries ourselves.
- **Decision:**
  - Drivers optionally implement `extractPresentation()` and `normalizePresentation()`. Together they produce a **structured visual spec** in `core`: reports → pages → visuals `{type, title, metrics[] (metric IDs), dimensions[], filters[] (IR predicates), sort, top_n, layout, format}`, plus slicers and parameters.
  - `exporters/supaboard` renders each page into a **prompt file** using a fixed template that follows the **dashboard prompt spec** (below). Rendering is deterministic, with no LLM (ADR-6).
  - Supaboard's AI builds the dashboard from the prompt, using the context already loaded (ADR-9).
  - We never write SQL or call the dashboard API.
- **Order:** give Supaboard the context first (`supaboard-context.md`, as knowledge), then paste each dashboard prompt into that agent's chat.
- **Dashboard prompt spec:** one file per report (amended 2026-11-07: Supaboard dashboards have pages, so one dashboard per report with one tab per page), `dashboards/<source>/<report>.prompt.md`, with these sections:
  1. **Header:** target dashboard name, plus the source platform, report and page.
  2. **Grounding:** "Use the metrics and tables from this agent's context; don't redefine them."
  3. **Widgets:** ordered by layout. Each one gives its title, chart intent, metric IDs, dimensions, filters, time window, sort, top-N, and width on the 48-column grid.
  4. **Manual steps:** anything the AI can't build, such as visuals we couldn't map. Filters and slicers are not manual: the AI creates them with `add_filter`.
  5. **Done when:** acceptance criteria, namely widget count, the metric used per widget, and the chart type family.

  The full spec lives in [plans/dashboard-prompt-spec.md](./plans/dashboard-prompt-spec.md) and is versioned in `manifest.json` (`dashboard_prompt_spec`).
- **Verification:** ~~a read-only REST check after the build~~. Dropped with the direct connection (2026-11-06). The prompt's "Done when" checklist has Supaboard's AI check its own result with `get_dashboard` and `screenshot_dashboard`.
- **Consequences:**
  - Consistent with ADR-8: we ship meaning; Supaboard executes.
  - Templates can be tuned to Supaboard's agent without touching the drivers.
  - Report usage also feeds the Prune pass.

### ADR-12: Amend ADR-5 scope for migration (approved 2026-10-13)
- **Decision:**
  - **In scope:** reading BI connection metadata, report, page and visual definitions, and RLS/OLS definitions from the BI tools.
  - **Optional offline input:** a schema snapshot exported from Supaboard (resource → database → table → columns). It validates bindings deterministically (column exists, type compatible) and can promote `inferred` bindings to `bound`.
  - **Still out of scope:** live warehouse connections, query execution, and generating queries.

### ADR-13: Security migrates as a report, not as policy
- **Context:** Supaboard has workspace RBAC and `denied_tables` / `denied_columns`, but no attribute-based row-level security yet.
- **Decision:**
  - Extract roles, RLS filters (as IR predicates plus the original DAX or calc) and OLS.
  - Emit a security report with:
    - suggested `denied_tables` / `denied_columns`;
    - agent `access_users` and per-agent scope splits for coarse cases;
    - a manual checklist for attribute-based RLS.
  - Never export credentials, or user PII beyond role names.
  - Revisit when Supaboard ships attribute-based RLS.

### ADR-14: Supaboard output profile
- **Decision:** the context builder supports target profiles. The `supaboard` profile:
  - keeps all pinned content within one budget (ADR-9);
  - makes each metric a self-contained knowledge doc. Supaboard's knowledge service (mem1) splits a doc at every heading, packs each section up to ~512 tokens (~2 KB), and gives every chunk an LLM-written situating header plus a summary of the whole doc (`services/mem1-sidecar/src/knowledge/ingest/`). So a metric doc needs short, self-contained sections, not a small total size; the earlier ≤ ~1.5 KB rule was dropped on 2026-10-23 after a real Metabase metric with compiled SQL came out at 2.5 KB. A single section over ~2 KB (a very long query) may still be split mid-block;
  - inlines the `ir-spec.md` sections a build uses into a skill body;
  - avoids the word "glossary" in Supaboard-facing titles, because Supaboard uses it for saved queries.

### ADR-8: Ship the IR and its spec; consuming agents generate queries at runtime
- **Context:**
  - DAX and Tableau calcs depend on query context (dimensions, filters, grain) that is unknown at build time but known at runtime, when the agent has a concrete question.
  - Targets vary: any SQL dialect, NoSQL stores (MongoDB, …), or the BI tool itself (DAX through Power BI's MCP for Import-mode models).
- **Decision:**
  - The output carries each metric's IR, field bindings, any source native queries, and `ir-spec.md`. The consuming agent writes and runs the query.
  - We build no query renderer and target no SQL dialect.
- **`ir-spec.md`:** the reference that gives every IR construct one fixed meaning, with translation patterns for SQL and MongoDB. For example: `context.remove_filters`, `grain.fixed`, `null_semantics: dax_blank`, time modifiers, field bindings, and `op: opaque` ("use the original expression; don't invent logic").
  - It lives in `core` next to the IR, and tests and type assertions keep the two from drifting ([plans/ir-spec.md](./plans/ir-spec.md)). The full version is published at [reference/ir-spec.md](./reference/ir-spec.md).
  - The context builder includes only the sections a build actually uses.
  - The spec version is recorded in `manifest.json`.
- **Trade-off:** query correctness now depends on the consuming agent. Mitigations:
  1. Worked examples (question → expected query pattern) next to tricky metrics: filter changes, fixed grain, time intelligence. Source them from Power BI verified answers where available. Keep 1–3 per domain.
  2. Ship source native queries as anchors the agent can reuse or check against.
  3. Complete field bindings. When the physical location is unknown (Power BI Import mode), say so and point to the BI tool as the query target.
  4. Opaque metrics give explicit instructions: use the original expression, or tell the user it can't be answered reliably.
  5. The benchmark measures IR → agent query → result accuracy against the BI tool's numbers, and drives spec improvements.
- **Not planned:** a deterministic `render(metric, context, target)` tool. That would be a semantic query compiler. We'll reconsider only if the benchmark shows agents translating unreliably.

## Open questions
Answered on 2026-10-13 in [research/open-questions.md](./research/open-questions.md):
- ~~Can MongoDB-backed query results become live Supaboard dashboard widgets?~~ Yes. On 2026-10-13 only `query_python` + `conn.run` worked; Supaboard `3a545ff9` (2026-10-15) fixed `query_mongo` widgets and applies dashboard filters to them as a `$match`.
- ~~Is Supaboard's internal REST API stable enough to target?~~ It is unversioned, but the routes we need are additive-only and swagger matches the router. The loader pinned a tested commit and checked `/docs/doc.json` before writing; it was removed on 2026-11-06 in favour of a markdown hand-off (plan 8).
- `getDefinition` on Pro-only Power BI tenants: no capacity requirement is documented, but it needs **write** permission on the model. Still to confirm on a real Pro-only tenant (plan 5).

## Asks for the Supaboard side
These are outside this repo. The full, ready-to-file list (7 open asks, with evidence and our workaround for each; re-checked 2026-10-23) is [supaboard-asks.md](./supaboard-asks.md); background is in [supaboard-integration.md §7](./research/supaboard-integration.md).
1. Include `table_config` docs in `get_schemas` results.
2. Let `read_skill` show markdown and text reference files.
3. Cap and rank verified queries in the general harness's pinned prompt.
4. A bulk, versioned agent import with upsert and external IDs.
5. ~~Let the AI create dashboard filter fields.~~ Not needed: the AI already has `add_filter`.
6. ~~Make `query_mongo` results usable as live widgets.~~ Shipped in Supaboard `3a545ff9`.
7. An API version or capability endpoint.
8. Scoped, namespace-bound API keys.
9. Longer term, a first-class metric object.
