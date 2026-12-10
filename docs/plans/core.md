# Plan: `core`

**Status:** implemented (2026-10-14). Tracks [task-manager.md item 2](../task-manager.md#2-core-planscoremd).
**Package:** `@s2ac/core` (`core/src`). It has no internal dependencies and no runtime dependencies.

`core` owns the canonical model that every driver produces and every output consumes:
- the schema, a superset of Apache Ossie (ADR-2);
- the metric IR (ADR-3, ADR-8);
- the driver contracts (ADR-1);
- validation;
- the shared passes.

It does no I/O. Everything in it is a pure function of its input, so outputs stay byte-identical (ADR-6).

## 1. Modules

| File | Contents |
|---|---|
| `ids.ts` | Slug IDs, `SlugAllocator`, field-reference helpers |
| `model.ts` | The canonical schema: `SemanticModel` and everything it contains |
| `ir.ts` | Metric IR node types, the op lists, and the tree walker |
| `driver.ts` | `PlatformDriver`, `SourceConfig`, `RawBundle`, `NormalizeResult`, `CoverageReport` |
| `validate.ts` | `validateModel`: required fields, uniqueness, references, IR well-formedness |
| `passes/*.ts` | `merge`, `dedupe`, `conflicts`, `definitions`, `prune` |
| `pipeline.ts` | `buildContext`: validate → prune → dedupe → definitions → merge → conflicts |
| `metricflow.ts` | `metricFlowType(ir)`: IR → MetricFlow metric type, for mapping notes and exporters |

## 2. Identifiers and references

- Every entity has a stable **slug ID**: lowercase ASCII letters, digits and `_`, matching `^[a-z0-9]+(_[a-z0-9]+)*$`.
  - Drivers create IDs with `slugify(name)`. A few symbols become words: `#` → `count`, `%` → `pct`, `Δ` → `delta`, `&` → `and`, `+` → `plus`.
  - Diacritics are stripped, and all other characters become separators.
  - `SlugAllocator` makes IDs unique within a namespace by appending `_2`, `_3`, …. **Drivers must allocate in a sorted order** (by name, then by source key), so the same input always gets the same IDs.
- The display name is kept separately in `name`, verbatim.
- **Field references** are strings, `"<dataset_id>.<field_id>"`. Slugs never contain dots, so this is unambiguous, and it reads the way the ADR-3 example does (`sales.amount`).
- Every other reference is a bare ID within the same model: metrics, datasets, datasources, parameters, roles.
- Across models (after merge), references are `{model, id}`.
- Source IDs in `s2ac.config.yaml` follow the same slug rule, because a source ID becomes its model's ID.
- `origin` on each entity keeps the platform's own key: a lineage tag, Metabase ID or LUID, and the object path. It is for traceability only. Outputs must not rely on it.

## 3. Canonical schema (`model.ts`)

There is one `SemanticModel` per configured source. The **bold** fields are Ossie core fields; everything else is our extension (ADR-2). The Ossie exporter (plan 13) moves extensions into `custom_extensions`.

| Entity | Fields |
|---|---|
| `SemanticModel` | `schema_version` (1), `id` (= source ID), `platform`, **`name`**, **`description`**, **`ai_context`**, **`datasets`**, **`relationships`**, **`metrics`**, `datasources`, `named_filters`, `parameters`, `calculation_groups`, `verified_queries`, `security`, `presentation`, **`custom_extensions`** |
| `Dataset` | `id`, **`name`**, `label`, **`description`**, **`ai_context`**, `role` (fact, dimension, bridge, parameter, calculation_group, measures, date, unknown), **`primary_key`**, **`unique_keys`**, **`fields`**, `hierarchies`, `hidden`, `binding`, `native_query`, `expressions`, `usage`, `certification`, `owner`, `tags`, `origin` |
| `Field` | `id`, **`name`**, **`label`**, **`description`**, **`ai_context`**, `kind` (column, calculated), **`datatype`**, **`dimension.is_time`** (+ `time_grain`), `semantic_type`, **`expressions`**, `ir` (row-level, for calculated columns), `hidden`, `display_folder`, `format`, `sort_by`, `binding`, `origin` |
| `Relationship` | `id`, **`from`** / **`to`** (dataset), **`from_columns`** / **`to_columns`** (field IDs), `cardinality`, `active`, `cross_filter` |
| `Hierarchy` | `id`, `name`, `description`, `levels[{name, field}]`, `hidden` |
| `Metric` | `id`, **`name`**, `label`, **`description`** (the author's), `definition_en`, `definition_source` (author, template), **`ai_context`**, `dataset` (home table), **`datatype`**, `format`, `display_folder`, `hidden`, `native_query`, **`expressions`**, `ir`, `null_semantics`, `variant_of`, `variants`, `usage`, `certification`, `owner`, `tags`, `origin` |
| `DataSource` | `id`, `name`, `kind`, `host`, `database`, `schema`, `mode`, `origin`. **No secrets, ever** (ADR-10) |
| `Binding` | `status` (bound, inferred, unbound, bi_only), `datasource`, `database`, `schema`, `table`, `column`, `path[]` (nested documents) |
| `NamedFilter` | `id`, `name`, `description`, `dataset`, `predicate` (IR), `expressions` (segments, Looker filters, Snowflake filters) |
| `Parameter` | `id`, `name`, `kind` (value, field), `datatype`, `default`, `allowed_values`, `range`, `choices` (the fields or metrics a field parameter switches between) |
| `CalculationGroup` | `id`, `name`, `dataset`, `precedence`, `items[{id, name, ordinal, expressions, ir, format}]`. Items use `selected_metric` |
| `VerifiedQuery` | `id`, `question`, `metrics[]`, `dimensions[]`, `native_query`, `source` (e.g. `copilot_verified_answer`), `origin`. Opaque answers keep only the question and the IDs |
| `Security` | `roles[{id, name, description, model_permission, row_filters[{dataset, predicate, expressions, dynamic}], object_permissions[{dataset, field, access}]}]`. **No members** (ADR-13) |
| `Presentation` | `reports[{id, name, filters, pages[{id, name, ordinal, size, filters, slicers, visuals}]}]` (ADR-11) |
| `Visual` | `id`, `type` (normalized chart family), `source_type`, `title`, `measures[{metric} \| {ir}]`, `dimensions`, `filters`, `sort`, `top_n`, `layout{x, y, width, height}` |

Shared shapes:
- `AiContext` is `{instructions?, synonyms[], examples[]}`. An Ossie string `ai_context` maps to `instructions`.
- `NativeQuery` is `{language: sql | mongodb | dax | mbql | other, dialect?, text, origin: source | bi_compiled, collection?}`. It is absent when the source has none; **we never derive one** (ADR-3).
- `Expression` is `{dialect, expression}`, following Ossie. Dialects: `dax`, `m`, `tableau`, `mbql`, `lookml`, `sql`, `mongodb`, `other`.
- `Usage` is `{views?, queries?, referenced_by?, period_days?}`. It comes from the platform's signals and feeds prune.
- `Certification` is `{status: certified | promoted | deprecated | none, note?}`.
- `Owner` is `{team}` only. **No person names or e-mails** (ADR-13).

Optional fields are omitted, never `undefined`: `stableStringify` rejects `undefined`. Arrays are always present, possibly empty, so consumers never null-check them.

## 4. Metric IR (`ir.ts`)

A metric's `ir` is a tree of nodes, each discriminated by `op`. It describes the value a metric computes **in the filter context of the question**. That context is unknown at build time and supplied by the consuming agent (ADR-8). The IR is target-neutral: no SQL strings, and neutral aggregation names.

**Metric-level nodes** produce one number per cell of the agent's result:

| `op` | Meaning | Typical sources |
|---|---|---|
| `aggregate` | `agg` over the rows of `dataset` that survive the context, of a row-level `expr`, optionally `filter`ed | `SUM`, `SUMX(T, a*b)`, `COUNTROWS`, `DISTINCTCOUNT`, Metabase aggregations, LookML measures |
| `metric` | The value of another metric | `[Sales Amount]` |
| `add`, `subtract`, `multiply` | n-ary arithmetic on metrics | `[A] - [B]` |
| `divide` | `numerator / denominator`; `on_zero: null \| error` | `DIVIDE` (null), `/` (error) |
| `negate` | unary minus | |
| `in_context` | Evaluates `of` under `modifiers[]` that change the filter context | `CALCULATE`, Tableau context, Looker filtered measures |
| `time` | Evaluates `of` over a shifted or accumulated period of `time_field` | `SAMEPERIODLASTYEAR`, `DATEADD`, `TOTALYTD`, `DATESINPERIOD` |
| `iterate` | Evaluates `of` once per distinct value of `over` (fields), then aggregates with `agg` | `AVERAGEX(VALUES(Date), [M])`, `MAXX` |
| `at_grain` | Evaluates `of` at a `fixed`, `include` or `exclude` grain | Tableau LOD |
| `if` | `condition` ? `when_true` : `when_false` (omitted means null). Not `then`/`else`, which would make IR objects look like Promises | `IF`, `SWITCH(TRUE(), …)` |
| `function` | A named scalar function: round, abs, floor, ceiling, sqrt, power, coalesce, min_of, max_of | `ROUND`, `ABS`, `COALESCE` |
| `literal`, `parameter` | A constant or a parameter's value | |
| `selected_metric` | The metric a calculation group item is applied to | `SELECTEDMEASURE()` |
| `opaque` | Not understood. `reason` says why; the original is in `expressions[]` | anything else |

**Row-level nodes** are allowed only inside `aggregate.expr`, `aggregate.filter`, predicates and calculated fields: `field`, `literal`, `parameter`, arithmetic, `function`, `if`, `opaque`. Validation enforces the level.

**Context modifiers** (`in_context.modifiers`) are applied in order:
- `remove_filters`, with a `scope`:
  - `all`: `REMOVEFILTERS()`, `ALL()`;
  - `dataset`: `ALL(T)`;
  - `fields`: `ALL(T[c])`;
  - `dataset_except`: `ALLEXCEPT`.

  `keep_visual_selection: true` means `ALLSELECTED`.
- `set_filter`: `predicate` with `mode: replace` (DAX's default: it replaces any existing filter on the same fields) or `intersect` (`KEEPFILTERS`, SQL `AND`).
- `use_relationship`: activates an inactive relationship (`USERELATIONSHIP`).

**Time transforms** (`time.transform`):
- `to_date{period, year_end?}`: YTD, QTD, MTD, WTD;
- `shift{period, offset}`: the same span moved by `offset` periods (`SAMEPERIODLASTYEAR` = `shift year -1`, `DATEADD`);
- `parallel_period{period, offset}`: the whole shifted period;
- `rolling{period, count}`: the trailing window ending at the context's last date (`DATESINPERIOD(…, -12, MONTH)`).

**Predicates** are structured (ADR-3):
- `compare{field, cmp: eq|ne|lt|lte|gt|gte, value}`, `in{field, values}`, `between{field, low, high}`, `is_null{field}`;
- `text{field, match: contains|starts_with|ends_with, value}`;
- `relative_period{field, period, start, end}`: whole periods `start`…`end` (inclusive) counted from the period containing today, relative to when the query runs (Metabase `time-interval`; added 2026-10-23, still IR version 1 because nothing has been published);
- `and{args}`, `or{args}`, `not{arg}`, `opaque{reason}`;
- in `if` conditions only, `compare_values{left, cmp, right}` (metric-level operands) and `is_blank{arg}`.

Values are `literal{value, datatype?}`, `parameter{parameter}` or `current_user{attribute}`; the last is used by dynamic RLS.

**Null semantics** are per metric (`null_semantics: sql | dax_blank`). With `dax_blank`, BLANK is treated as 0 in arithmetic and comparisons, and an all-blank result is null. `ir-spec.md` (plan 3) gives the translation.

**Partial understanding:** `opaque` can appear inside a larger tree. `irStatus(ir)` returns `complete`, `partial` or `opaque`. Coverage counts use it, and agents get rule 4 of ADR-8 for anything that isn't `complete`.

`IR_VERSION` (2; 1 until `relative_period` bounds became optional on 2026-11-06) is exported for the manifest. `IR_METRIC_OPS`, `IR_ROW_OPS`, `IR_PREDICATE_OPS` and `IR_TIME_TRANSFORMS` are runtime lists, so the spec generator (plan 3) and validation can't drift from the types.

### Example

```ts
// 'Sales Amount (LY)' = CALCULATE([Sales Amount], SAMEPERIODLASTYEAR('Calendar'[Date]))
{ op: "time", time_field: "calendar.date", transform: { kind: "shift", period: "year", offset: -1 },
  of: { op: "metric", metric: "sales_amount" } }

// 'Margin % Overall' = ROUND(CALCULATE([Margin %], REMOVEFILTERS()), 2)
{ op: "function", name: "round", args: [
  { op: "in_context", modifiers: [{ op: "remove_filters", scope: "all" }],
    of: { op: "metric", metric: "margin_pct" } },
  { op: "literal", value: 2 } ] }
```

## 5. Driver contracts (`driver.ts`)

```ts
interface PlatformDriver<Raw = unknown, RawPres = unknown> {
  platform: PlatformId
  extract(source: SourceConfig, ctx: DriverContext): Promise<RawBundle<Raw>>          // I/O
  normalize(raw: RawBundle<Raw>): NormalizeResult                                     // pure
  extractPresentation?(source: SourceConfig, ctx: DriverContext): Promise<RawBundle<RawPres>>
  normalizePresentation?(raw: RawBundle<RawPres>, model: SemanticModel): PresentationResult  // pure
}
```

- `SourceConfig` is `{id, platform, input: files{path} | api{url, apiVersion?}, credentials: {name: {env}}}`. It holds credential **references** only.
- `DriverContext` gives the driver its only access to the outside world: `secret(ref)` (resolves a credential reference), `fetch`, and `readFile`/`listFiles`. Tests replace it (`fakeContext` in the shared kit). The real one is `createDriverContext` in `platforms/shared`, with retry, rate limiting and a secret-leak guard ([platforms.md §2](./platforms.md#2-the-real-drivercontext-contextts)).
- The CLI appends `RawBundle.gaps` to the driver's coverage entries, so `normalize` doesn't have to copy them. It also checks that the model ID equals the source ID.
- `RawBundle<T>` is `{platform, source, format, payload, gaps}`. It is JSON-serializable, so it can be saved as a sample and replayed through `normalize` offline.
- `NormalizeResult` is `{model, report}`.
- `CoverageReport` is `{source, platform, counts, entries[]}`.
  - Each entry is `{kind, level, code, object{type, id?, name}, message}`.
  - `kind` is one of: skipped, unmapped, partial, permission, blocker, unsupported, pruned, note.
  - `code` is a stable machine string (e.g. `pbi.import_mode`).
  - `coverageCounts(model)` fills `counts` (datasets, fields, metrics, and metrics by IR status), so drivers can't miscount.
  - `sortCoverage` orders entries deterministically.

ADR-11's `extractPresentation` is split into an I/O half and a pure half, for the same reason `extract` and `normalize` are split.

## 6. Validation (`validate.ts`)

`validateModel(model)` returns `ValidationIssue[]`, each `{severity: error | warning, code, path, message}`. It never throws. `assertValidModel` throws on errors and is used by the pipeline.

It checks:
- **Shape first:** every object and always-present list is checked before anything reads it. If the shape is wrong, only those issues are returned, so malformed driver output gives issues instead of a crash. A `validator_crash` issue is the backstop.
- **Enums:** datatypes, roles, cardinality, data source kind and mode, certification status, null semantics, query language, visual type, model permission.
- **Privacy (ADR-10, ADR-13):** owners, roles and data sources accept only their defined keys, so `owner.email` or `roles[].members` is an error. A data source `host` must not contain `@`, `?` or `#`. Coverage text has URL credentials and query strings removed (`redactUrls`). The manifest records a source path outside the config's directory only by its last segment.
- **Required fields and ID format:** `schema_version`, a slug ID and a non-empty name on every entity.
- **Uniqueness:** IDs within each namespace (datasets, fields within a dataset, metrics, …).
- **References:** relationship and key columns, hierarchy levels, `sort_by`, bindings → datasources, metric `dataset`, IR field/metric/parameter references, named filters, security datasets and fields, verified-query metrics, presentation measures and dimensions, `variant_of`/`variants`.
- **IR well-formedness:**
  - each op's required members;
  - `count_rows` takes no `expr`, and every other aggregation needs one;
  - the row-level vs metric-level rules;
  - `selected_metric` only in calculation group items;
  - `percentile` needs `p` in [0, 1];
  - `iterate`/`at_grain` need at least one field (except `fixed` with none, which means the grand total);
  - finite numeric literals.
- **Metric reference cycles** (error).
- **Bindings:** `bound` needs a table or path; `unbound`/`bi_only` must not claim a column (warning).

## 7. Passes (`passes/`)

They run in the order the pipeline uses. Every pass is pure and returns a new value; none mutates its input.

1. **Prune** `prune(model, policy) → {model, removed[]}`
   - Policy: `drop_deprecated` (default true), `drop_hidden_unreferenced` (default false), `min_usage`, `max_metrics`.
   - Ranking: certified first, then usage (views + queries), then how often the metric is referenced, then ID.
   - **Closure rule:** a metric that a kept metric, visual, verified query or calculation group depends on is always kept.
   - Removed metrics become `pruned` coverage entries.
2. **Dedupe** `dedupe(model) → model`
   - Recognises time-intelligence variants of a base metric:
     - `time(shift|to_date|rolling|parallel_period, metric(B))`;
     - `subtract(metric(B), metric(V))`, which is the delta;
     - `divide(subtract(B, V), V)`, which is the % delta;
     - chains of these, e.g. YTD of LY.
   - The variant gets `variant_of: B`, and the base gets `variants[{metric, kind}]`. Kinds are composed labels, e.g. `ly`, `ytd`, `ytd_ly`, `rolling_12m`, `delta_ly`, `pct_delta_ly`.
   - **It removes nothing**: visuals still reference variants. The context builder renders variants compactly under their base.
3. **Definitions** `definitions(model) → model`
   - Sets `definition_en` on every metric.
   - When an author description exists, it is used verbatim apart from trimming surrounding whitespace (`definition_source: author`).
   - Otherwise it uses a deterministic English template built from the IR and display names (`definition_source: template`). For example: "Sum of Quantity × Net Price over Sales.", "Sales Amount for the same period one year earlier (by Calendar[Date]).", or, for opaque metrics, "Defined by a DAX expression that could not be translated; see the original expression."
4. **Merge** `merge(models) → Context`
   - The context is `{models (sorted by ID), shared_entities, conflicts: []}`.
   - It fails on duplicate model IDs.
   - `shared_entities` groups datasets from different models that are bound to the same physical table (datasource kind + database + schema + table, case-insensitive). The context builder can then say "the same table as …".
5. **Conflicts** `conflicts(context) → Context`
   - Groups metrics across models by **term**: the normalized name and every synonym.
   - It compares IR fingerprints in which field references are replaced by their physical binding when bound. So `sum(sales.amount)` in Power BI equals `sum(orders.amount)` in Metabase if both bind to `dw.public.orders.amount`.
   - Each group gets a status:
     - `agree`: the same fingerprint;
     - `differ`: different fingerprints, listing both definitions;
     - `unknown`: at least one side isn't `complete`.

`buildContext(results, options)` in `pipeline.ts` runs validation (errors stop the build), then each pass. It returns `{context, coverage[]}` with pruned entries appended to each source's report.

## 8. Mapping notes

### IR → MetricFlow (`metricFlowType`)

| IR shape | MetricFlow type |
|---|---|
| `aggregate` (with an optional `filter`) | `simple` (a measure with `agg`, `expr` and `filter`) |
| `divide(a, b)`, where both sides are simple or metric refs | `ratio` (numerator and denominator) |
| `time{to_date}` or `time{rolling}` over a simple metric | `cumulative` (`grain_to_date` or `window`) |
| `time{shift}` of a metric | `derived` with `offset_window` |
| arithmetic over metrics, `function`, `if` | `derived` |
| `in_context` with only `set_filter` over a simple metric | `simple` with a `filter` |
| `in_context` with only `set_filter` over a metric reference | `derived`, with a filter on the input metric |
| `in_context` with `remove_filters` or `use_relationship`, `iterate`, `at_grain`, `parallel_period`, `parameter`, `selected_metric` | none: MetricFlow can't express them. The exporter keeps the IR in an extension |
| `opaque` | none |

MetricFlow filters always intersect (`AND`). A `replace` filter (DAX's default) gives a different answer only when the question also filters the same field. The mapping accepts it, and the IR stays the authority.

### IR → Ossie

- An Ossie `metric.expression` is a list of `{dialect, expression}`. We emit our `expressions[]` verbatim. When `native_query.language` is `sql`, we also emit it as `{dialect: ANSI_SQL, expression}`.
- The IR, `definition_en`, variants, usage, certification and bindings go into `custom_extensions` under `vendor_name: "s2ac"`.
- `ai_context` maps one-to-one (instructions, synonyms, examples).
- Ossie has no IR, so an Ossie round-trip loses only what lives in our extension.
- Plan 13 implements this.

## 9. Tests

- Unit tests sit next to each module (`*.test.ts`).
- A hand-built canonical model of the Sales sample (`core/src/testing/sales-model.ts`) is the shared fixture. It includes simple, ratio, time-intelligence, opaque and calc-group metrics, RLS roles and one report page.
- `cli/src/commands/build.test.ts` runs `build` with a fake driver and the real `DriverContext`. It proves the contract, the pipeline, the manifest coverage output, byte-identical rebuilds, and that resolved secrets never reach the output.
- `core/src/testing` is exported as `@s2ac/core/testing` (builders plus the Sales model), so drivers' saved-sample tests can reuse it.

## 10. Out of scope here

- Rendering markdown and `ir-spec.md` (plans 3 and 7).
- Credential resolution and HTTP ([platforms.md](./platforms.md), plan 4).
- Any platform parsing (plans 5, 6, 11 and 12).
