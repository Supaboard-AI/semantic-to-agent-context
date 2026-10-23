# Plan: `context-builder`

**Status:** implemented (2026-10-23). Rendering calculation groups and parameters moved to plan 5; the open questions in §13 are settled with plan 6. Tracks [task-manager.md item 7](../task-manager.md#7-context-builder-planscontext-buildermd).
**Package:** `@s2ac/context-builder` (`context-builder/src`). It depends only on `core`.

`context-builder` turns the built `Context` (after every core pass) into the markdown tree an agent reads: `INDEX.md`, domain, entity and metric files, `glossary.md`, `ir-spec.md` and `manifest.json`. It is a pure function. It does no I/O, uses no LLM, and the same input gives byte-identical output (ADR-6).

**Metabase first.** The build order (task manager, 2026-10-23) makes Metabase the first platform working end to end. This plan is shaped for that:
- The templates are shown with the Metabase Sample Database (`orders`, `products`, `people`, `reviews`).
- Tests run on a hand-built canonical model of that database (§11). It's the model plan 6's driver must produce, so the driver can be checked against it when it lands.
- Constructs only Power BI has (calculation groups, field parameters, `dax_blank` caveats) render minimally for now, and fully when plan 5 lands (§12).
- What Metabase gives us shapes the content rules. Metrics usually carry a Metabase-compiled SQL query (`native_query`, `origin: bi_compiled`) next to a simple IR. Native questions bring SQL or MongoDB pipelines. Segments become named filters. Saved questions become verified queries.

## 1. Modules

| File | Contents |
|---|---|
| `render.ts` | `renderContext(input)`: the entry point; returns every output file |
| `layout.ts` | Output paths and relative links for every object |
| `domains.ts` | Assigns datasets, metrics and named filters to domains (§4) |
| `templates/*.ts` | One renderer per file type: `index.ts`, `domain.ts`, `entity.ts`, `metric.ts`, `glossary.ts` |
| `md.ts` | Small markdown helpers: escaped table cells, fenced blocks, anchors |
| `budget.ts` | Byte budgets, estimated tokens, `BudgetError` (§8) |
| `profiles.ts` | `default` and `supaboard` profiles (§10) |
| `examples.ts` | Picks worked examples from verified queries (§7) |
| `manifest.ts` | Exists today; gains the `files[]` list (§9) |

No new dependencies. Hashes use `Bun.CryptoHasher`.

## 2. API and wiring

```ts
interface RenderInput {
  context: Context            // from core's buildContext
  coverage: CoverageReport[]
  profile: Profile
  manifest: Omit<Manifest, "ir_spec" | "files" | "coverage">   // tool, versions, sources: the CLI knows these
}

/** Path → file text, sorted by path. Includes ir-spec.md and manifest.json. Throws BudgetError. */
function renderContext(input: RenderInput): Map<string, string>
```

- `s2ac build` keeps owning I/O and the secret guard. It calls `renderContext`, runs `ctx.guard.assertClean` on every file, and then writes them. Today `build.ts` renders `ir-spec.md` and `manifest.json` itself; both move into `renderContext`, so `build.ts` only wires the pieces together.
- `manifest.json` is rendered last, because it lists the hash of every other file.
- A budget failure throws before anything is written, the same way a secret leak does.

## 3. Output layout

```
<out>/
  INDEX.md                          always loaded; the entry point
  domains/<model>.md                one per domain (§4)
  entities/<model>/<dataset>.md     one per rendered dataset
  metrics/<model>/<metric>.md       one per metric, variants included
  examples/<model>/<query>.md       one per worked example (§7)
  glossary.md                       synonyms → canonical names; omitted when empty
  ir-spec.md                        only the sections this build uses (plan 3)
  manifest.json
```

- **Paths come from slug IDs only** (`core/src/ids.ts`), so they are stable and need no escaping. The model ID is part of every path, so two sources can never collide.
- **Every metric gets its own file.** One rule is simpler than "only complex metrics", the `supaboard` profile needs per-metric docs anyway (ADR-14), and an agent always finds a metric at the same kind of path.
- **Links are relative** markdown links. Anchors are explicit (`<a id="…">`), like `ir-spec.md`, so links don't depend on how a renderer slugifies headings.
- No `AGENTS.md` copy and no JSONL. Add them when a consumer asks.

## 4. Domains

- **v0: one domain per source model.** For Metabase, that's one domain per configured Metabase source, named after the model.
- Each dataset, metric and named filter belongs to the domain of its model, so assignment needs no heuristics.
- A large instance can exceed the domain budget (§8). The build then fails and names the file. Splitting a model into several domains (for example per Metabase database or top-level collection, through a `domain:` tag the driver sets) is open question 3 in §13. We'll decide it with plan 6, when a real instance shows the sizes.

## 5. Templates

Only the order and the rules are fixed here; exact wording gets settled in golden tests. Each file starts with its most important content and ends with its longest (expressions, queries), following the lost-in-the-middle findings ([llm-context-evidence.md §3.6](../research/llm-context-evidence.md)).

### `INDEX.md` (always loaded)

```markdown
# Sample Database: agent context

> Semantic layer extracted from Metabase (source `sample`) by s2ac 0.1.0. 4 tables, 6 metrics.
> Metric logic is in each metric's IR; ir-spec.md says how to turn IR into a query.

## How to use
- Find the metric below, open its file, and build the query from its IR and bindings.
- If a metric isn't listed, say so. Don't invent one.
- If a metric is marked opaque, follow its file's instructions. Never guess its logic.

## Rules
- Amounts are in USD and include tax.            ← from model ai_context.instructions, verbatim

## Metrics
| Metric | Definition | Domain |
|---|---|---|
| [Revenue](metrics/sample/revenue.md) | Sum of order totals, including tax. Variants: ytd | Sample |

## Domains
- [Sample](domains/sample.md): orders, products, people, reviews; 6 metrics

## Conflicts                                       ← only when the conflicts pass found any
- "revenue": Metabase `sample/revenue` and Power BI `sales/revenue` **differ**. Ask the user which one they mean.
```

- **Metrics table:** base metrics only (variants are listed in the definition cell), ranked by certification, then usage, then ID. Prune already sorts this way inline (`passes/prune.ts`, the `max_metrics` branch). `core` pulls that sort out into an exported comparator, so the two lists can't drift. Capped at 30 rows; the rest are a line linking to the domain files.
- **Rules:** each model's `ai_context.instructions` verbatim, under the model's name when there is more than one. There's no generic advice: it costs accuracy and tokens ([ETH study](../research/llm-context-evidence.md#33-agentsmd-claude-skills-and-progressive-disclosure)).
- **Conflicts and shared entities** come from core's merge and conflicts passes, under "Terms in more than one source" and "Tables in more than one source". They appear only when non-empty, so a single Metabase source has neither section. A conflict is named by its first matching term in code-unit order, as the conflicts pass collapses one set of metrics to one term.

### `domains/<model>.md`

```markdown
<a id="sample"></a>
# Domain: Sample

Metabase · postgres `sample.public` (direct)

## Entities
| Entity | Grain / description | Key |
|---|---|---|
| [orders](../entities/sample/orders.md) | One row per order. | id |

## Joins
- orders.product_id → products.id (many-to-one)
- orders.user_id → people.id (many-to-one)

## Metrics
| Metric | Definition | Variants |
|---|---|---|
| [Revenue](../metrics/sample/revenue.md) | Sum of order totals, including tax. | ytd |

## Named filters
- `large_orders` on orders: total > 100

## Examples                                         ← §7
```

- **Joins are listed in full.** They're the most common failure ([§2.2 there](../research/llm-context-evidence.md#22-schema-linking-findings-why-less-schema-helps)), and one line each is cheap. Inactive relationships are marked `(inactive)`.

### `entities/<model>/<dataset>.md`

```markdown
<a id="orders"></a>
# Entity: orders

One row per order.
- Binding: postgres `sample.public.orders` (bound)
- Primary key: id
- Joins: product_id → products.id (many-to-one) · user_id → people.id (many-to-one)

| Field | Type | Meaning | Notes |
|---|---|---|---|
| total | decimal | Order total incl. tax | currency |
| created_at | datetime | When the order was placed | time |

## Named filters
## Defined by query                                  ← dataset.native_query, e.g. a Metabase SQL model
```

- **Field columns:** label or name, datatype, description, notes. Notes compress the hints: `semantic_type` (`currency`, `category`), `time`, `→ products.id` for foreign keys, synonyms, `hidden`.
- **Hidden fields** are left out, unless an IR, relationship or named filter references them. Metabase sensitive fields never reach the model in the first place (plan 6).
- **Binding status is always stated.** `unbound` and `bi_only` add a fixed instruction: the physical location is unknown, so query the BI tool or tell the user (ADR-8 mitigation 3).

### `metrics/<model>/<metric>.md`

````markdown
<a id="revenue"></a>
# Metric: Revenue

Sum of order totals, including tax.                 ← definition_en (author or template)
- Defined on: [orders](../../entities/sample/orders.md) · decimal · currency
- Status: certified · 412 views (30 days)
- Variants: [Revenue YTD](revenue_ytd.md) (ytd)

## IR
```json
{"op":"aggregate","agg":"sum","dataset":"orders","expr":{"op":"field","field":"orders.total"}}
```
Read with [ir-spec.md](../../ir-spec.md#aggregate). Field bindings: orders.total → postgres `sample.public.orders.total`.

## Source query (Metabase-compiled, postgres)
```sql
SELECT SUM("public"."orders"."total") AS "sum" FROM "public"."orders"
```

## Original expression (mbql)
```json
["sum", ["field", 503, null]]
```
````

- **IR:** compact one-line JSON from `stableStringify`. Each file links to the `ir-spec.md` sections its IR uses. `irSpecUsage` takes a whole `Context` today, so `core` exports the per-tree walk it already contains.
- **Bindings:** one line per field the IR uses, so the file is enough on its own.
- **Opaque or partial IR** (`irStatus`): the IR section becomes one fixed line, with a link to [ir-spec.md `opaque`](../reference/ir-spec.md#opaque): "No complete IR. Reuse the source query if there is one, else the original expression, else say this metric can't be answered reliably." The source query, if any, moves up to second place.
- **Source queries:** SQL fenced as `sql` with its dialect named. MongoDB pipelines fenced as `json`, with the collection named.
- **Variant files** name their base metric and the variant kind at the top.

### `glossary.md`

```markdown
# Glossary
| Term | Means |
|---|---|
| sales | metric [Revenue](metrics/sample/revenue.md) |
| customer | entity [people](entities/sample/people.md) |
```

- Built from `ai_context.synonyms` on metrics, datasets and fields, sorted by the normalized term (`normalizeTerm` from the conflicts pass).
- Omitted when there are no synonyms. Metabase glossary terms need a core field first (§13, question 2).

## 6. Content rules

- **Ordering:** objects sort by ID within each section (`compareCodeUnits`). Fields are the exception: they keep the source's column order, which carries meaning. INDEX's metric table is the only ranked list.
- **Escaping:** table cells escape `|` and newlines. Descriptions are kept verbatim and never reworded.
- **What is not rendered:** `origin` keys (platform IDs are traceability only, per the core plan), presentation (dashboards are plan 9), security (the security report is plan 8). Their counts are already in coverage.
- **No timestamps** and no absolute paths anywhere. The extraction date in INDEX comes from the input, not the clock. Until a driver supplies one, it is left out.

## 7. Worked examples

- Taken from `verified_queries` (Metabase saved questions, Power BI verified answers), 1–3 per domain (ADR-8 mitigation 1).
- **Selection:** queries that reference a metric whose IR has a filter, context modifier, time transform or `at_grain` come first, then the rest. Ties break by ID. If a model has no verified queries, the section is left out; we never write examples ourselves.
- **Render:** each example is its own file, `examples/<model>/<query>.md`: the question, the metrics and dimensions it uses (linked), then its native query fenced as in §5. The domain file lists the examples one line each, and a metric file links to the examples that use it.
- Why separate files (2026-10-23): on a real Metabase instance, three compiled queries took 7 KB of an 8 KB domain file. The domain file stays an index; queries are read on demand.

## 8. Budgets and token counting

- **Budgets are in UTF-8 bytes.** There's no tokenizer dependency (ADR-7). The manifest also records an estimate, `est_tokens = ceil(bytes / 4)`.
  - Ceiling: the estimate is rough for non-English text and code-heavy files. Swap in a real tokenizer only if the benchmark shows budgets set in the wrong place.
- **Defaults (`default` profile):**

  | File | Budget |
  |---|---|
  | `INDEX.md` | 8 KB |
  | `domains/*` | 8 KB |
  | `entities/*` | 8 KB |
  | `metrics/*` | 4 KB |
  | `examples/*` | 4 KB |
  | `glossary.md` | 8 KB |
  | `ir-spec.md` | none (its size is fixed by the sections used; recorded only) |

- **Over budget fails the build.** `BudgetError` lists every file over its budget with its size, not just the first. The renderer never truncates silently. Whether to degrade instead (drop descriptions, move long expressions to their own file) is open question 4.
- Budgets are fixed per profile. A config override comes when someone needs one.

## 9. Determinism and manifest

- Byte-identical output for identical input. CI already builds twice and byte-compares; the golden tests (§11) catch any change.
- `manifest.json` gains:
  ```ts
  files: Array<{ path: string; kind: "index" | "domain" | "entity" | "metric" | "glossary" | "ir_spec"; sha256: string; bytes: number; est_tokens: number; id?: string }>
  ```
  - Sorted by path. `id` is `<model>/<object>` for domain, entity and metric files.
  - The manifest doesn't list itself.
  - The loader (plan 8) uses the hashes for idempotent re-imports.
- `MANIFEST_VERSION` stays 1. Nothing has been published yet, so the field is added in place.

## 10. Profiles

```ts
interface Profile {
  id: "default" | "supaboard"
  budgets: Record<FileKind, number | undefined>
  /** Section title for the synonym file; Supaboard uses "glossary" for saved queries (ADR-14). */
  glossaryTitle: string
}
```

- `default`: §8's budgets, title `Glossary`.
- `supaboard`: metric files ≤ 1.5 KB, so each one survives Supaboard's re-chunking as one knowledge doc (ADR-14), and the title `Terms and synonyms`.
- The rest of ADR-14 is plan 8's job, because it concerns the bundle rather than the markdown: the pinned-content budget, inlining the IR spec into a skill body, and making each metric doc self-contained in Supaboard terms.
- `config.output.profile` already accepts both IDs.

## 11. Tests

- **Metabase sample fixture:** `core/src/testing/metabase-sample.ts`, a hand-built canonical model of the Metabase Sample Database. It covers:
  - four bound datasets on an H2 data source, foreign keys, semantic types and synonyms;
  - simple metrics with `bi_compiled` queries, a ratio (average order value) and a filtered aggregate (widget revenue);
  - an opaque metric with only a native SQL query;
  - a SQL model dataset, a segment and two saved questions.

  Metabase has no time-intelligence variants, so variants are covered by the Sales model.

  It lives in `core/testing` next to the Sales model, so plan 6's driver tests can compare their output with it.
- **Golden tests:** the Metabase fixture (default and `supaboard` profiles), the Sales model, and both together. In the two-source case, Sales Amount gets the synonym "revenue", so INDEX shows a `differ` conflict with Metabase's Revenue. Shared tables and `agree`/`can't be compared` conflicts are unit-tested with two copies of the Metabase model. Each renders the full file map and compares it with checked-in files under `context-builder/test/golden/<case>/`. They're regenerated with `bun run gen:golden`, the same pattern as `gen:ir-spec`.
- **Unit tests:**
  - Determinism: shuffling the input order doesn't change the output.
  - Escaping.
  - Every relative link resolves to a rendered file and anchor.
  - The budget error lists every file that is over.
  - Hidden-field closure.
  - Opaque metric rendering.
  - Example selection.
- **CLI:** `build.test.ts` checks that a guard failure or budget failure leaves no files.

## 12. Build order

1. Fixture, layout, and `renderContext` with the entity and metric templates. Move `ir-spec.md` and `manifest.json` rendering in from `build.ts`.
2. Domain file, `INDEX.md` and glossary.
3. Budgets, `files[]` in the manifest, profiles.
4. Worked examples, conflicts and shared entities, variants.
5. Power BI-only constructs (calculation groups, parameters) get a `context.not_rendered` coverage entry (kind `unsupported`, level `warning`), so the gap is visible in the manifest. Rendering them as a short section in the domain file is a plan 5 task.

Steps 1–3 are enough for the Metabase end-to-end run with plan 6.

## 13. Open questions

1. **Sample values for fields.** Metabase field values (`/api/field/:id/values`) are high-signal for filter literals ([evidence §2.3](../research/llm-context-evidence.md#23-what-kind-of-semantics-helps-most)), but `Field` has nowhere to put them. Proposal: add `sample_values?: string[]` (capped at 20) to `Field` in core with plan 6, and render it in the entity's Notes column.
2. **Glossary terms.** Metabase 0.59+ has glossary terms (term + definition) with no matching core object. Proposal: add `glossary: Array<{term, definition, synonyms}>` to `SemanticModel` with plan 6, and render it in `glossary.md`.
3. **Splitting large models into domains** (§4): by Metabase database, by collection, or by a driver-set `domain:` tag.
4. **Degrade or fail when over budget** (§8). v0 fails. Revisit after the first real instance.

## 14. Out of scope here

- The Supaboard bundle, the loader and the security report (plan 8).
- Dashboard prompts (plan 9).
- Ossie and ktx exports (plan 13).
- Any LLM enrichment (ADR-6).
