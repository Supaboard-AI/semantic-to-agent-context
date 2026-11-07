# Plan: `benchmark`

**Status:** harness and the Metabase question set built (2026-10-23); no paid run yet. Tracks [task-manager.md item 10](../task-manager.md#10-benchmark-plansbenchmarkmd).
**Package:** `@s2ac/benchmark` (`benchmark/`), private and never shipped. ADR-5's testing exception allows it to run agent-written queries on sample data; the product never does.

The question the benchmark answers: **does the context s2ac builds make an agent answer business questions correctly?** It replicates the design of the best-matching study ([llm-context-evidence.md §4.6](../research/llm-context-evidence.md#46-validate-with-our-own-benchmark), arXiv 2604.25149): the same questions under different amounts of context, scored by executing the agent's query and comparing results, not text.

## 1. Setup

```
Metabase sample fixture (core/testing)  ──► s2ac context tree (in memory, profile default)
synthetic data, same schema (seeded)    ──► DuckDB, in memory, tables "PUBLIC"."ORDERS", …
questions (benchmark/questions/*.yaml)  ──► agent (Claude, tool loop) ──► SQL ──► DuckDB ──► score vs gold
```

- **Data:** generated deterministically (fixed seed and dates) to the Sample Database's schema: orders, people, products, reviews. Metabase's own sample data isn't redistributed (it's under Metabase's license); only the schema is used, as in the fixture. Table and column names match the fixture's bindings (`"PUBLIC"."ORDERS"."TOTAL"`), so Metabase's compiled SQL in the fixture runs unchanged.
- **Context:** built from `metabaseSampleModel()` with the real pipeline (`buildContext` + `renderContext`), exactly what `s2ac build` writes.
- **Model access:** through an AI gateway, so Anthropic and OpenAI models run through the same code: `--gateway openrouter` (`OPENROUTER_API_KEY`) or `--gateway vercel` (`AI_GATEWAY_API_KEY`). Both speak the OpenAI-compatible Chat Completions API (`gateway.ts`, plain `fetch`). `--model` (or `S2AC_BENCH_MODEL`, e.g. in `.env`) takes the gateway's model ID (`anthropic/…`, `openai/…`) and is checked against the gateway's model list before anything is spent; `--list-models anthropic/` prints them.
- **Request:** the same for every model: tools with `strict: true`, `tool_choice: auto`, `reasoning: {effort}` (default `medium`; the gateways map it to Claude's adaptive thinking or OpenAI's reasoning effort), `max_tokens: 16000`, and the system prompt cached (OpenRouter: top-level `cache_control`; Vercel: on the system message). Reasoning details are passed back between tool turns. No model fallbacks: a fallback would silently swap the model being measured; a `content_filter` finish is recorded as a refusal.

## 2. Conditions

Every condition gets the same tools: `run_sql` (execute on DuckDB, first 50 rows back), `submit_answer {sql}` and `cannot_answer {reason}`. Only the context differs:

| Condition | System prompt | Extra tool |
|---|---|---|
| `schema` | The database schema (tables, columns, types from DuckDB) | none |
| `index` | Schema + `INDEX.md` | none |
| `tree` | Schema + `INDEX.md` | `read_context_file {path}`: any file in the tree, `ir-spec.md` included |

`tree` is how a real agent uses the output: the index is always loaded, the rest is read on demand. Each question gets at most 10 turns.

## 3. Questions (`benchmark/questions/metabase-sample.yaml`)

Each question has an `id`, the `question` as a user would ask it, a `category`, and either `gold` (DuckDB SQL) or `answerable: false`.

| Category | Tests |
|---|---|
| `metric` | A metric on its own (Revenue, Order count, …) |
| `breakdown` | A metric by a dimension, often across a join |
| `filtered` | A metric under a filter, a segment, or a date range |
| `opaque` | The SQL-only metric (repeat customer rate): the agent must reuse the source query |
| `model` | The SQL-defined model (customer lifetime value) |
| `wording` | Business words that don't match column names ("sales", "signup channel") |
| `unanswerable` | Data the context doesn't have (profit, currency conversion); the right answer is `cannot_answer` |

**Expected answers come from the BI tool where it has one.** For every metric with a Metabase-compiled query in the fixture, a test runs that query on the same data and checks it equals the gold result. Gold SQL for breakdowns and filters is written by hand and reviewed. Questions avoid relative dates ("last 30 days"), whose answers would change daily.

Version 1 has 41 questions (37 answerable, 4 not); the plan target is 50–100, grown as failures show what's missing.

## 4. Scoring

- **Answerable questions:** the agent's submitted SQL is executed; it is correct when its result **contains the gold result**:
  - every gold column matches a distinct result column (extra columns are allowed);
  - rows match as a multiset under that mapping (row order is ignored; "top N" is checked as a set);
  - numbers match within `max(0.01, 1e-6 × |gold|)`; dates compare as ISO dates; text exactly.
- **Unanswerable questions:** correct only if the agent calls `cannot_answer`.
- Wrong: SQL that errors, a different result, `cannot_answer` on an answerable question, running out of turns, a refusal.

## 5. Report

`bun run bench --gateway … --model …` writes `benchmark/results/<run-id>/` (git-ignored): one JSONL line per question and condition (answer, verdict, turns, tool calls, tokens, latency, error) and `summary.md`: accuracy per condition, overall and per category, with mean input/output tokens, cached tokens and latency. Results are published by copying a reviewed `summary.md` into `docs/benchmark/`.

## 6. Cost and what CI runs

- A run calls the model for every question × condition (123 agent runs in version 1). The system prompt is cached across questions. Expect roughly $10–20 per full run on a top Claude or GPT model; `--limit` and `--conditions` make smaller runs. **Runs are started by a person, never by CI.**
- `bun test` (CI) covers everything that doesn't call the model: the data is deterministic, every gold query runs and returns rows, gold equals Metabase's compiled SQL for every metric that has one, the scorer, and the prompts for each condition.

## 7. Later

- The Supaboard condition (an agent before and after `s2ac load`) is deferred with the Supaboard connection.
- A local MongoDB condition, for the IR spec's MongoDB patterns.
- Power BI's Sales model as the second sample (plan 5).
- Review the IR spec against the failures and tighten unclear sections.
