# Viability assessment

**Date:** 2026-10-13
**Verdict:** **Viable, but only if we are differentiated.** The technical path works for every target platform, and there is solid evidence that this kind of context makes agents more accurate. The risk is in the market, not the technology. BI vendors, data catalogs and at least one funded open-source tool (ktx) are moving into the same space. A plain "export metadata to markdown" tool would get absorbed. A tool that **normalizes across BI tools** and **keeps context within a token budget**, starting with **Power BI and Tableau**, has a clear opening.

This document summarizes the detailed notes in [`research/`](./research). Claims are cited there.

## Scope

**In scope:** reading the semantic layer that BI tools already hold (models, measures, relationships, hierarchies, descriptions, synonyms, certifications, usage, vendor AI instructions), normalizing it, and deriving **business definitions and context** as markdown for agents.

**Objective definitions, not just prose.** Two agents can read the same plain-English definition differently. Each metric therefore also carries a structured IR, defined by a shipped `ir-spec.md`, and the consuming agent generates the actual query at runtime for its own target, SQL or NoSQL ([ADR-8](./architecture.md#adr-8-ship-the-ir-and-its-spec-consuming-agents-generate-queries-at-runtime)). When the semantic layer already contains a native query (SQL or, for example, a MongoDB pipeline), or the BI tool can produce one, we keep it verbatim as an anchor:
- Looker: LookML `sql:` for dimensions, measures, derived tables and joins.
- Metabase: native questions and models (SQL or MongoDB pipelines), segment and metric SQL, and MBQL compiled by Metabase itself (`/api/dataset/native`, which compiles without querying the warehouse).
- Tableau: custom SQL and initial SQL in datasources.
- Power BI: native SQL inside M partition sources (`Value.NativeQuery`, `Sql.Database` with a `Query` option).
- Omni, ThoughtSpot, Sigma, Superset: SQL expressions in their model exports.

**Out of scope:**
- **Querying:** we don't generate or execute queries, or build a semantic query compiler. Consuming agents write queries from the IR at runtime.
- **Our own translation:** we don't translate DAX, Tableau calcs or LODs into SQL or any other query language. They become IR, and the original is kept verbatim. Metrics without a source query are marked `native_query: none`.
- **Warehouses:** we don't connect to, introspect or sample a data warehouse. Physical table names appear only if the BI model itself reports them.
- **Other sources:** we don't ingest dbt, Notion, docs or other tribal knowledge in v0.

The BI tools are the only source of truth we read. For Supaboard migration, that includes connection, report and security metadata ([ADR-12](./architecture.md#adr-12-amend-adr-5-scope-for-migration-approved-2026-10-13)).

**Supaboard:** the project is independent, but a core objective is to feed Supaboard's agents and to drive migration from Power BI, Tableau and others to Supaboard. Context loads through a structured bundle; dashboards migrate as prompt files that Supaboard's AI builds ([ADR-9 to ADR-14](./architecture.md#adr-9-exporterssupaboard-a-versioned-bundle-and-a-loader)).

---

## 1. Is the problem real?

**Yes.** Giving an agent semantic context makes analytics answers more accurate:

| Evidence | Result | Source |
|---|---|---|
| Paired study, 100 questions, 3 frontier models, one ~4 KB hand-written markdown file of definitions | +17–23 pp (≈46–51% → ≈68%, p<0.01); the context file mattered more than the choice of model | [llm-context-evidence.md §2](./research/llm-context-evidence.md) |
| dbt Labs semantic layer benchmark (2026, vendor) | 64.5% raw text-to-SQL vs 98–100% through the semantic layer | same |
| data.world knowledge-graph benchmark (vendor) | 16% → 54% | same |
| Snowflake Cortex Analyst (vendor) | 51% → 90%+ | same |
| BIRD benchmark (academic) | about +20 pp from short "evidence" hints | same |

Caveat: most of these studies are small or run by vendors. **None of them test context extracted from BI tools specifically.** We should run that benchmark ourselves; see §6.

## 2. Can we get the data out? (Platforms layer)

| Platform | Best method | Fallback | Fidelity | Main blocker |
|---|---|---|---|---|
| **Power BI / Fabric** | Fabric REST `getDefinition` → TMDL (full model, plus the `Copilot/` folder with AI instructions and verified answers) | Admin Scanner API (tenant-wide, lossy); PBIP/TMDL Git repo; XMLA/INFO functions (Premium only) | High | `getDefinition` needs **write** permission on each model. It is blocked for encrypted sensitivity labels. Behavior on Pro-only tenants is unverified. |
| **Tableau** | Metadata API (GraphQL) for inventory, calculated-field formulas, lineage, certifications | Download `.tdsx` via REST and parse the XML for relationships, joins and parameters | Medium–High | No API returns relationships with join keys. The XML format is undocumented. Limits and permissions can silently return partial data. The Metadata API is off by default on Server. |
| **Metabase** | REST + API key (works on OSS): database metadata, models, metrics, measures, segments, glossary | Serialization YAML (paid plans only) | Medium (high since v59 Library) | MBQL is not a stable interface. Descriptions are often sparse. |
| **Looker** | LookML Git repo + API 4.0 `lookml_model_explore` | Project-files API | Very high | Resolving `extends`, refinements and Liquid templates |
| Omni / ThoughtSpot / Sigma | Single export endpoint for model YAML/TML/spec | – | High | Smaller install base |
| Superset / Qlik | Dataset API / Engine WebSocket | – | Low / Hard | Thin semantic layer (Superset); per-app session model (Qlik) |

Details: [power-bi.md](./research/platforms/power-bi.md), [tableau.md](./research/platforms/tableau.md), [metabase.md](./research/platforms/metabase.md), [looker-and-others.md](./research/platforms/looker-and-others.md).

**Conclusion:** extraction is feasible everywhere. The hard part is **permissions and how customers are onboarded**, not the APIs. Every connector should also accept files as input (PBIP/TMDL repos, `.tdsx` files, LookML repos, Metabase YAML) as well as live API calls. File input needs no credentials, is easy to test, and many enterprises already keep these files in Git.

## 3. Is normalization needed? (`core` + platform drivers)

**Yes. Your instinct is right.**

- **Size:** an enterprise Power BI model is roughly **100k–500k tokens of raw TMDL**. That is an estimate, not a measurement. Most of it is noise: GUIDs, annotations, M code, hidden and helper objects, auto date tables. A **10–30× reduction** looks achievable.
- **More context makes answers worse:** information buried in the middle of a long context scored *below having no context at all* (53.8% vs 56.1%, "lost in the middle"). Near-duplicate distractors such as `Sales LY`, `Sales YTD`, `Sales MoM` hurt the most (context-rot study).
- **A standard exists to build on:** **Apache Ossie** (formerly Open Semantic Interchange, Apache 2.0, incubating since 2026-07) defines datasets, fields (expressions tagged by dialect), relationships, metrics, and an `ai_context` slot at every level. It is still a pre-1.0 draft. **It has no Power BI, Tableau or Metabase converters yet, and Microsoft is not a member.**
- **What Ossie lacks and we must add:** original BI expressions (DAX, Tableau calc, MBQL), hierarchies, display folders, usage counts, certification and ownership, verified queries, named filters and segments, and RLS notes. These would go in our own schema, or in Ossie `custom_extensions`.

Recommendation: **design the normalized schema as a superset of Ossie** and keep an Ossie export path.

> **Update (architecture):** there is no standalone normalizer. Each platform driver maps to the canonical schema in `core`, and shared steps (merge, dedupe, conflicts, definitions, prune) run in `core`. Queries are generated by consuming agents at runtime, not by us (ADR-8). See [architecture.md](./architecture.md) (ADR-1 to ADR-4, ADR-8).

## 4. What should the markdown look like? (Context builder layer)

The evidence points to these choices:

- **Format barely matters:** across 9,649 runs, markdown, YAML and JSON performed about the same. Size and focus are what count. Use markdown tables and `key: value` lines, and avoid custom compressed notations.
- **Progressive disclosure:** keep one small file that is always loaded, and load detail on demand.
  - Vercel found a compressed 8 KB index in AGENTS.md beat on-demand Skills (100% vs 79%).
  - Splitting files by domain has scaled to 10,000 tables.
- **Write it deterministically, don't generate it with an LLM:** LLM-generated AGENTS.md files *reduced* task success by about 3% and raised cost by over 20% (ETH Zurich).

Proposed output (full spec in [llm-context-evidence.md §4](./research/llm-context-evidence.md)):

```
context/
  INDEX.md            # ≤ 8 KB, always loaded: top 15–30 metrics, domain list, global rules
  domains/<d>.md      # per subject area, ≤ 4–6 KB
  entities/<t>.md     # per table/dataset: grain, PK, fields, join paths with cardinality
  metrics/<m>.md      # complex metrics only: definition, IR, native query (if any), original expression, worked examples
  ir-spec.md          # meaning of every IR construct used in this build + translation patterns
  glossary.md         # synonyms → canonical names
  manifest.json       # ids, paths, hashes, token counts
```

## 5. Competitive landscape

| Threat | What they do | Our gap / angle |
|---|---|---|
| **BI vendors' own AI features** | Power BI "Prep data for AI" + MCP servers, Tableau MCP, Metabase MCP and agent API, Looker MCP / Gemini | Each one is locked to a single tool and served live. Nobody normalizes *across* tools. |
| **Data catalogs** (Atlan, DataHub, OpenMetadata, Select Star, Secoda, Coalesce) | Ingest BI metadata, expose it over MCP | They capture metadata mainly for lineage. They don't keep full DAX or calc semantics, and they don't shape context for LLMs. |
| **ktx (Kaelio)**, Apache 2.0, YC, ~1.6k★ | Semantic YAML plus wiki markdown in Git, served over MCP | **No Power BI; Tableau exists only as an unmerged community PR.** It keeps SQL expressions only, so DAX and calc meaning is lost by design. It needs an LLM and outputs are nondeterministic. There is no token budgeting, and a warehouse is required. `main` has been quiet since 2026-07-07. See [ktx.md](./research/competitors/ktx.md). |
| **pbi-context**, MIT, small | Power BI → markdown + MCP | Single platform. It validates the idea and shows it is easy to copy. |

**Where we can stand out:**
1. Deep **Power BI and Tableau** support. These are the largest install bases, and incumbents cover them least well.
2. **Compile rather than serve:** deterministic, git-diffable, offline markdown that needs no credentials at agent time.
3. **Context that fits a token budget is the product**, with hard per-file budgets enforced at build time.
4. Every measure as a **plain-English definition**, a **target-neutral IR** with a shipped spec (objective, works for SQL and NoSQL), the **native query from the semantic layer** whenever it exists, and the **original expression verbatim** (DAX, Tableau calc, MBQL or LookML). ktx keeps only SQL it can map to a warehouse table, and rewrites the rest as LLM prose.
5. **Collect the AI hints vendors already store:** Power BI Copilot instructions and verified answers, and Tableau and Metabase descriptions and glossaries.
6. **Prune by usage:** rank by how often a measure appears on certified or popular dashboards.
7. **Detect conflicts across tools:** for example, "Revenue" defined differently in Power BI and Metabase.
8. **Contribute Power BI, Tableau and Metabase → Ossie converters** upstream for distribution and credibility.

Reusable code: the DataHub and OpenMetadata connectors are Apache 2.0 Python. We can borrow their auth and paging handling, but write our own extractors, because theirs throw away the semantic detail we need.

## 6. Key risks and mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| Microsoft or Salesforce make in-tool AI context "good enough" | High | Our value is the *cross-tool* view and use outside their tools (any agent, any IDE). Don't compete within a single tool. |
| ktx adds Power BI and Tableau | Low–Medium | Their schema can't hold DAX or calc meaning, and development has stalled ([ktx.md](./research/competitors/ktx.md)). Move fast on Power BI and Tableau depth, distribute as open source, and offer ktx YAML as an export target so we feed them instead of competing head-on. |
| Customers won't grant write access to Power BI models | High | Accept PBIP/TMDL Git repos as input. Use the Scanner API as a lossy tenant-wide fallback. |
| Tableau partial results arrive silently | Medium | Check completeness: compare counts across APIs and record warnings in `manifest.json`. |
| Undocumented formats (Tableau XML, Power BI Copilot files) change | Medium | Keep parsers isolated. Run fixture-based tests against sample models. |
| Plain-English definitions misstate complex DAX or LOD logic | Medium | Build definitions from deterministic templates and author descriptions. Always ship the original expression next to the definition. Flag definitions with low confidence. The IR is the objective reference; wherever a source native query exists, it is shipped as an anchor. |
| Consuming agents translate the IR into wrong queries | Medium | Precise `ir-spec.md`, worked examples for tricky metrics, native-query anchors, and benchmark-measured IR→query accuracy ([ADR-8](./architecture.md#adr-8-ship-the-ir-and-its-spec-consuming-agents-generate-queries-at-runtime)). |
| No proof the output actually helps | – | **Build a benchmark early:** schema only vs + INDEX.md vs + full tree, 50–100 questions, using the Contoso, Superstore and Metabase sample models. |

## 7. Recommended scope for v0

1. **Platforms:** Power BI (file input: PBIP/TMDL first, then `getDefinition`) and Metabase (REST, easy, works on OSS). Tableau next. Looker after that.
2. **Core:** a canonical schema that is a superset of Ossie; the target-neutral metric IR and its spec; our own DAX parser in the Power BI driver; shared steps for deduplication, conflicts, definitions and pruning.
3. **Context builder:** the INDEX, domain, entity and metric layout above, with token budgets enforced.
4. **Benchmark harness** alongside, so every change can be measured. It includes IR → agent-generated query → result accuracy against the BI tool's numbers.

Open questions to settle before planning:
- ~~**Runtime language.**~~ Decided: TypeScript on Bun, distributed as an npm package ([ADR-7](./architecture.md#adr-7-typescript-on-bun)). Consequence: the DataHub and OpenMetadata Python connectors are reference material only, not reusable code.
- **Distribution.** An OSS CLI plus Git output first, with an MCP server added later.
- **Pro-only Power BI tenants.** Docs list no capacity requirement for `getDefinition`, but it needs write permission on each model ([open-questions.md §1](./research/open-questions.md#1-fabric-getdefinition-on-pro-only-tenants)). Still to confirm on a real Pro-only tenant; the result changes the onboarding story.
