# Evidence: does semantic/metadata context improve LLM analytics, and how should it be formatted?

Research date: 2026-10-13. Sources are linked inline. **[unverified]** means the figure came only from a secondary source or could not be checked against the primary. **[vendor]** means the benchmark was run by a party that sells the approach being tested.

---

## 1. TL;DR

- **The direction of the effect is consistent across every study found.** Adding business semantics (definitions, joins, metric logic) to LLM text-to-SQL raises accuracy by roughly **+17 to +40 pp**, and the effect is largest on KPI- and metric-style questions. Most studies are small and vendor-run. The best independent-looking study is a 100-question paired benchmark ([arXiv 2604.25149](https://arxiv.org/abs/2604.25149)). It found that **a 4 KB hand-written markdown document** raised accuracy by **17 to 23 pp** for three frontier models, and that the document mattered more than the choice of model.
- **Models have improved, and the gap has narrowed but not closed.** In dbt's 2026 rerun, raw text-to-SQL went from 32.7% (GPT-4, 2023) to 64.5%, while the semantic layer reached 98 to 100% on questions it could answer ([dbt](https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026)).
- **Format (markdown, YAML, or JSON) matters far less than content and size.** In 9,649 experiments, format had no significant effect on accuracy, while file-native navigation and model tier did ([arXiv 2602.05447](https://arxiv.org/abs/2602.05447)). YAML and markdown are cheaper in tokens than JSON.
- **More context is not free.** The "lost in the middle" effect and context rot are real, and LLM-generated `AGENTS.md` files can *hurt* results ([ETH](https://arxiv.org/abs/2602.11988)). Small, curated, always-loaded indexes plus on-demand detail files are the pattern with the best evidence ([Vercel](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals), [Anthropic skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)).

---

## 2. Evidence that semantic layers and metadata improve accuracy

### 2.1 Summary table

| Study | Setup | Without semantics | With semantics | Notes |
|---|---|---|---|---|
| data.world KG benchmark, Nov 2023 ([report](https://data.world/mstatic/assets/pdf/kg_llm_accuracy_benchmark_11132023_public.pdf), [arXiv 2311.07509](https://ar5iv.labs.arxiv.org/html/2311.07509)) | GPT-4 zero-shot, 43 questions, OMG P&C insurance schema | **16%** (SQL over raw schema) | **54%** (SPARQL over a knowledge graph/ontology) | **0%** on high-schema-complexity KPI questions without the KG ([blog](https://data.world/blog/generative-ai-benchmark-increasing-the-accuracy-of-llms-in-the-enterprise-with-a-knowledge-graph)). **[vendor]** |
| data.world follow-up, Jun 2024 ([arXiv 2405.11706](https://arxiv.org/html/2405.11706v1)) | Same benchmark plus ontology-based query checks and LLM repair | 16% | about 72% (a **4.2x** lift) | 72% is derived from 16% × 4.2 and is approximate. **[vendor]** |
| dbt Labs 2023 (as summarized) | Same ACME Insurance benchmark via the dbt Semantic Layer | 16.7% | **83%** on answerable questions | Secondary summary ([Delphi](https://delphihq.substack.com/p/delphi-at-100-dbt-semantic-layer)). **[vendor]** |
| **dbt Labs 2026** ([blog](https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026), [repo](https://github.com/dbt-labs/dbt-llm-sl-bench)) | 11 questions × 20 runs, 15 tables, Sonnet 4.6, Opus 4.6, GPT-5.3-Codex, GPT-5.2 | Text-to-SQL, pre-modeling: **64.5%** (2023 GPT-4: 32.7%) | SL on answerable ("not too many hops") questions: **100%** (2023: 83.1%) | After a light remodel (3 LLM-generated dbt models): Sonnet 4.6 scored **90.0% text-to-SQL vs 98.2% SL**, GPT-5.3-Codex **84.1% vs 100%**. Opus 4.6 SL scored 87.2 to 87.5%. Higher reasoning effort added latency (8 s → 20 s+) without accuracy gain. **[vendor]** |
| **Rumiantsau & Fokeev, Apr 2026** ([arXiv 2604.25149](https://arxiv.org/abs/2604.25149)) | 100 questions, Contoso Retail on ClickHouse; Claude Opus 4.7, Sonnet 4.6, GPT-5.4; schema only vs schema plus **4 KB markdown doc** (measures, conventions, disambiguation rules) | **45.5 to 50.5%** | **67.7 to 68.7%** | **+17 to 23 pp, p < 0.01.** Models within a tier were statistically indistinguishable. "Changes the task rather than the model." This is the **most directly relevant result for our product.** |
| Snowflake Cortex Analyst ([eng blog](https://snowflake.com/en/engineering-blog/cortex-analyst-text-to-sql-accuracy-bi)) | Internal set of 150 BI questions; star schemas, time series, window functions | GPT-4o single-prompt: **51%** | Cortex Analyst plus semantic model: **90%+** | About 2x GPT-4o and about 14% above an unnamed competitor. Uses multi-gold column precision and recall scoring. **[vendor]** |
| AtScale plus Cortex Analyst ([AtScale](https://atscale.com/blog/semantic-layer-cortex-analyst-accuracy/)) | AtScale NLQ benchmark | 16% raw SQL / 54% "industry average with semantic context" | **100%** | **[vendor]**. The 16% and 54% appear to reuse the data.world numbers. |
| Google Looker ([blog](https://cloud.google.com/blog/products/data-analytics/gemini-in-looker-deep-dive)) | Internal tests | — | Data errors in gen-AI NL queries cut by **up to two-thirds** | No methodology given. **[vendor]** |
| Atlan ([MCP explainer](https://atlan.com/know/what-is-atlan-mcp/)) | Internal | — | "**38% SQL accuracy lift**" from governed metadata | **[vendor, unverified]** |
| BIRD (Li et al., NeurIPS 2023) | GPT-4, BIRD test set, with or without per-question "external knowledge evidence" | **34.88%** | **54.89%** | **+20 pp** from short evidence notes covering numeric reasoning, domain knowledge, synonyms, and value illustrations ([review](https://liner.com/review/can-llm-already-serve-as-a-database-interface-a-big)). SEED shows that *auto-generated* evidence can match or beat human evidence ([arXiv 2506.07423](https://arxiv.org/pdf/2506.07423)). |
| Spider 2.0 ([arXiv 2411.07763](https://www.arxiv.org/pdf/2411.07763)) | 632 enterprise workflows (BigQuery, Snowflake, dbt); schemas often have more than 1,000 columns | At launch, the o1-preview agent scored **17 to 21.3%** (differs by paper version) vs about 91% on Spider 1.0 | — | Shows that enterprise schema scale, not SQL syntax, is the bottleneck. Spider 2.0-Lite top reported: 52.9% ([BenchLM](https://www.benchlm.ai/benchmarks/spider2Lite), July 2026). A third-party Spider 2.0 leaderboard shows scores above 90% for agentic systems ([benchmarklist](https://benchmarklist.com/benchmarks/spider_2_0/)). **[unverified variant]** |

### 2.2 Schema linking findings (why *less* schema helps)
- Schema linking means selecting only the relevant tables and columns. It reduces noise and tokens, and it "sharpens model focus even when the entire schema fits" ([SchemaGraphSQL, arXiv 2505.18363](https://arxiv.org/abs/2505.18363v1)).
- Excess schema context "enlarges the reasoning space" and interferes with table selection ([ProSPy, arXiv 2606.05836](https://arxiv.org/pdf/2606.05836)).
- RSL-SQL warns about the opposite risk: aggressive pruning can omit needed elements ([arXiv 2411.00073](https://arxiv.org/pdf/2411.00073v2)).
- LinkAlign (EMNLP 2025) treats "filtering irrelevant items" and "grounding in redundant schemas" as the two core challenges at multi-database scale. It reports 33.09% on Spider 2.0-Lite with open-source LLMs ([ACL](https://preview.aclanthology.org/setup/2025.emnlp-main.51)).
- **Implication.** Our output should make linking easy. A compact index lets the agent pick a domain or entity, then load only that file. Join paths should be stated explicitly, because joins are the most common failure: dbt's "too many hops" failures were all join-path problems.

### 2.3 What kind of semantics helps most
- **Metric and KPI definitions and join paths.** Without semantics, models scored 0% on KPI questions in the data.world study. dbt's failures were concentrated in multi-hop joins.
- **Disambiguation rules, conventions, and synonyms.** These are the contents of the 4 KB doc in arXiv 2604.25149. They are also the four BIRD evidence types: numeric reasoning, domain knowledge, synonyms, and value illustration.
- **Sample and enum values** for filter literals. Snowflake includes `sample_values`, `is_enum`, and Cortex Search for high-cardinality values ([spec](https://docs.snowflake.com/en/user-guide/views-semantic/semantic-view-yaml-spec)).
- **Verified question→query pairs.** These are first-class in Snowflake (`verified_queries`), Power BI ("verified answers"), and Genie (example SQL).
- **Failure modes differ.** Semantic-layer failures surface as errors, while text-to-SQL failures look like plausible wrong answers ([dbt](https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026)). Context files should therefore tell the agent *when not to answer*, for example when a metric is undefined or ambiguous.

### 2.4 Caveats on the evidence
- **Studies are small.** They used 11, 43, 100, and 150 questions, and most use a single schema.
- **Most numbers are vendor-produced:** dbt, data.world, Snowflake, AtScale, Google, and Atlan.
- **The arXiv 2604.25149 paper** is the best match to our "markdown context file" approach, but it is a single dataset. **[authors' affiliation not checked]**
- **None of these studies tests BI-tool-extracted context** (DAX or Tableau calcs translated to markdown). That remains an open question we should benchmark ourselves; see §4.6.

---

## 3. Best practices for formatting context

### 3.1 Markdown vs JSON vs YAML
- **Accuracy: no significant format effect at frontier tier.** Across 9,649 runs, 11 models, YAML, Markdown, JSON, and TOON, and schemas of 10 to 10,000 tables, format did not significantly change accuracy (χ²=2.45, p=0.484) ([arXiv 2602.05447](https://arxiv.org/abs/2602.05447)). Two things did matter:
  - **File-native retrieval** (an agent grepping and reading partitioned files) gave +2.7 pp for frontier models but −7.7 pp for open models.
  - **Domain-partitioned files** let agents navigate schemas of 10,000 tables.
- **Tokens: compact or unfamiliar formats can backfire.** TOON used **38% more tokens than YAML** despite files about 25% smaller, because of grep-output density and unfamiliar patterns. Markdown's token overhead versus YAML ranged from +7% (Gemini Flash) to +105% (Claude Opus), attributed to retrieval verbosity (same paper, via [search summary](https://arxiv.org/pdf/2602.05447)) **[detail not checked in full text]**.
- **Tables.** For tabular data, CSV is the most token-efficient and HTML costs about 3x more ([TQA-Bench, arXiv 2411.19504](https://arxiv.org/pdf/2411.19504)).
- **Community benchmarks** (195 questions): JSON 47.3k tokens at 86.2%, YAML 37.4k at 87.4%. That is about 21% fewer tokens for YAML at equal accuracy ([Reddit snapshot](https://reddit.sentinel-team.org/posts/1skoybj/snapshots/2026-04-18T00%3A03%3A06.91994Z)) **[unverified, self-reported]**.
- **Practical reading.**
  - Use **markdown** for prose, headings, and navigation, since LLMs and humans both parse it well and it is grep-friendly.
  - Use **compact markdown tables or YAML-ish key: value lines** for field lists.
  - Avoid deep JSON (braces and quotes cost tokens).
  - Avoid exotic compressed formats.
  - Keep notation **conventional and consistent**, because unfamiliar notation increases tokens and errors.

### 3.2 llms.txt
- **The convention.** A `/llms.txt` markdown file holds an H1 title, a blockquote summary, and H2 sections of links with one-line descriptions, plus an optional `llms-full.txt` ([llmstxt.org](https://llmstxt.org/)) [prior knowledge of spec].
- **Adoption is growing but consumption is low.** In May 2026, **97% of llms.txt files received zero requests** and AI retrieval bots made 1.1% of requests ([PPC Land / Ahrefs](https://ppc.land/llms-txt-adoption-rises-8-8x-but-97-of-files-get-zero-ai-requests/)). Instances went from 4,088 to 36,120 between June 2025 and May 2026. Google has said it does not support the file.
- **Takeaway.** Use llms.txt as a **format pattern** for our index file: title, summary, and a curated link list with one-line descriptions. Do not expect crawlers to use it. Our consumers are agents pointed at a directory or repo.

### 3.3 AGENTS.md, Claude Skills, and progressive disclosure
- **Anthropic Agent Skills** load in three levels ([Anthropic engineering](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)):
  - (1) YAML frontmatter `name` and `description` is always loaded.
  - (2) the SKILL.md body is loaded when the skill is relevant.
  - (3) bundled files and scripts are loaded only on demand, so the total content can be "effectively unbounded".
  - Reported guidance: about 100 tokens of metadata, a body under about 500 lines or about 5k tokens ([mirror](https://www.mintlify.com/anthropics/skills/spec/overview)) **[secondary]**.
  - Skills were released as an open standard in December 2025 ([SwirlAI](https://www.newsletter.swirlai.com/p/agent-skills-progressive-disclosure)) **[secondary]**.
- **Vercel's evals** ([Vercel blog](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals)) tested Next.js 16 APIs released after the training cutoff:
  - A **compressed 8 KB docs index in AGENTS.md reached a 100% pass rate**, versus 79% maximum for skills. The skill was never invoked in 56% of cases.
  - The original 40 KB was compressed to 8 KB (−80%) without losing accuracy.
  - Critics note the evals were single-shot ([codeminer42](https://blog.codeminer42.com/stop-putting-best-practices-in-skills/)).
- **ETH Zurich, "Evaluating AGENTS.md"** ([arXiv 2602.11988](https://arxiv.org/abs/2602.11988)) used AGENTbench, 138 tasks:
  - **LLM-generated** context files **reduced success by about 3% and raised cost by more than 20%**.
  - Human-written files gave about +4% but raised cost by up to 19%.
  - Agents follow instructions literally and over-explore.
  - **Implication for us:** our output *is* generated context, so it must be terse, factual, and free of generic instructions that trigger extra work. **[model list conflicting across secondary sources]**
- **Anthropic, "Effective context engineering"** ([post](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)) frames context as a finite attention budget. It recommends the smallest high-signal token set and **just-in-time retrieval** of lightweight identifiers (file paths, links) that the agent dereferences with tools, plus compaction and notes.

### 3.4 Chunking per entity vs one big file; index files
- **Evidence for partitioning.**
  - Domain-partitioned files scaled to 10,000 tables ([arXiv 2602.05447](https://arxiv.org/abs/2602.05447)).
  - pbi-context and ktx both emit per-entity or per-table files plus an index ([pbi-context](https://github.com/Osc2405/pbi-context), [ktx](https://github.com/Kaelio/ktx)).
  - Cube recommends one cube per business entity, with views as curated facades ([Cube docs](https://docs.cube.dev/docs/data-modeling/cubes)).
- **Evidence for a single always-loaded file.**
  - Vercel's 8 KB index outperformed on-demand retrieval.
  - arXiv 2604.25149 achieved its gains with a single 4 KB document.
- **Synthesis: hybrid.** Use one **small always-loaded index** (under 8 KB) that already contains the most important definitions inline, plus **per-domain or per-entity files** for depth. The index should be enough to answer most common questions without any further reads.

### 3.5 Retrieval vs full context
- **Full context works when the corpus is small.** dbt's text-to-SQL run loaded the full schema, which the authors note does not scale. Long-context degradation argues against dumping everything.
- **Retrieval (RAG or grep) is needed at scale**, but adds a failure mode: the agent may not retrieve, as in the 56% non-invocation rate in Vercel's evals. File-native grep retrieval helped frontier models (+2.7 pp) and hurt weaker ones (−7.7 pp).
- **Recommendation.** Use full context below about 8 to 15k tokens per agent task. Above that, use an index plus on-demand files. Optionally emit JSONL per entity for embedding-based RAG, as pbi-context does.

### 3.6 Lost in the middle and context rot
- **Lost in the middle** ([Liu et al., TACL 2024, arXiv 2307.03172](https://arxiv.org/html/2307.03172v3)). For GPT-3.5-Turbo with 20 documents, accuracy was **75.8%** when the answer was at position 1, **53.8%** in the middle (position 10), and **63.2%** at the end. The **closed-book score was 56.1%**, so mid-context information was *worse than no context*. The result is a U-shaped curve, even for long-context models.
- **Context rot** ([Chroma, July 2025](https://trychroma.com/research/context-rot), [code](https://github.com/chroma-core/context-rot)). Across 18 models, reliability drops as input length grows, even on trivially simple tasks. **Topically similar distractors** hurt most. Third-party figures of 20 to 50% drops from 10k to 100k tokens are **[unverified]**.
- **Implications for BI context.**
  - Many near-duplicate measures (for example `Revenue`, `Revenue LY`, `Revenue YTD`, `Revenue (old)`) are exactly the "similar distractor" case. Deduplicate, group variants, and drop hidden or deprecated objects.
  - Put the most important definitions **first**, and repeat critical rules briefly at the end if a file is long.

---

## 4. Recommendations for our markdown output

### 4.1 Layout (progressive disclosure, three levels)
```
context/
  INDEX.md                  # always loaded; at most 8 KB (~2k tokens)
  AGENTS.md -> INDEX.md     # optional symlink/copy for AGENTS.md-aware tools
  domains/<domain>.md       # per subject area / semantic model / Cube-view analogue; ≤ 4–6 KB each
  entities/<dataset>.md     # per table/dataset: fields, keys, joins; loaded on demand
  metrics/<metric>.md       # only for complex metrics (long DAX/calc, caveats, examples)
  glossary.md               # synonyms → canonical names (grep target)
  manifest.json             # machine index: ids, paths, hashes, token counts, source platform, Ossie export path
  ossie/<model>.yaml        # optional Ossie-compatible export of the normalized model
```

### 4.2 INDEX.md contents (the evidence-backed "4 to 8 KB" file)
1. One-paragraph scope: source platform(s), extraction date, and freshness.
2. **The top 15 to 30 metrics** as a markdown table: `name | plain-English definition | grain/time dimension | domain file`. These should be chosen by usage and certification (usage-weighted pruning).
3. **The domains list**, in llms.txt style: `- [Sales](domains/sales.md): orders, revenue, discounts; fact=orders`.
4. **Global rules** (at most 10 bullets): fiscal calendar, currency, timezone, "exclude test accounts", and default filters. These are the disambiguation rules that drove +17 to 23 pp.
5. **Instructions for missing information**: "If a metric is not listed, say so; do not invent one."
6. No generic advice. The ETH study shows that generic or LLM-written fluff costs accuracy and tokens.

### 4.3 Per-entity and per-domain file conventions
- **Header:** a one-line purpose, the grain ("one row per order line"), the primary key, and the source (`warehouse.schema.table`, in OpenLineage-style naming).
- **Fields table** with compact columns: `name | type | description | synonyms | sample values/enum`. Omit hidden and technical columns, and collapse obvious ones.
- **Joins** stated as explicit paths with cardinality: `orders.customer_id → customers.id (many-to-one)`. Join paths are the top failure mode.
- **Metrics:** for each one, give the plain-English definition, then the original expression in a fenced block (`dax`, `tableau`, or `sql`), then an optional SQL translation marked `confidence: high|medium|low`, then additivity notes (semi-additive, non-additive dimensions), default filters, and format and units.
- **Verified Q→query examples** (from Power BI verified answers, Snowflake verified queries, or curated examples). Limit these to 1 to 3 per domain, since examples are high-signal but expensive.
- **Stable anchors.** Use slug headings (`### metric: net_revenue`) so agents can grep and deep-link.

### 4.4 Token discipline
- Measure tokens per file during the build and fail it when budgets are exceeded. Record the counts in `manifest.json`.
- Prefer markdown tables and `key: value` lines over JSON. Avoid custom compressed notations, which the TOON result shows can backfire.
- Deduplicate near-identical measures, such as time-intelligence variants: list the base metric once with "variants: LY, YTD, MoM". This reduces similar distractors and context rot.
- Order content by importance: definitions first, long expressions last.
- Make output deterministic (sorted, stable) so that diffs are reviewable in git, which mirrors ktx's review workflow.

### 4.5 Normalized schema
- Align it with **Apache Ossie**: datasets, fields (with dialect-tagged expressions), relationships, metrics, and `ai_context{instructions, synonyms, examples}`.
- Add, via `custom_extensions` or our own fields, the Snowflake-style AI attributes (`sample_values`, `is_enum`, `verified_queries`, named `filters`), and the BI specifics that Ossie lacks: hierarchies, display folders, usage counts, certification, owner, and the source-platform expression.

### 4.6 Validate with our own benchmark
- Replicate the arXiv 2604.25149 design: compare schema-only, schema plus our INDEX.md, and schema plus the full tree, using two or three models and 50 to 100 questions on public BI sample models (the Contoso Power BI sample, Tableau Superstore, the Metabase sample DB).
- Report accuracy, tokens, and latency. This would be the first public evidence for *BI-extracted* context, and it doubles as marketing.
