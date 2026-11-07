# Plan: `ir-spec`

**Status:** implemented (2026-10-14). The review against benchmark results is tracked in plan 10. Tracks [task-manager.md item 3](../task-manager.md#3-ir-spec-plansir-specmd).
**Code:** `core/src/ir-spec/`. The full generated spec is at [../reference/ir-spec.md](../reference/ir-spec.md).

`ir-spec.md` is the reference we ship next to the metric IR (ADR-8). Consuming agents read it to turn a metric's IR into a query for their own target (any SQL dialect, MongoDB, …). It gives every IR construct:
- one fixed meaning;
- SQL and MongoDB translation patterns;
- an example.

## 1. Where it lives and why

- `core` owns the IR, so it also owns the spec (architecture.md, package table). The context builder only decides which file the spec goes into.
- The **prose** is in `core/src/ir-spec/spec.md`, one section per construct. It is imported as text (`with { type: "text" }`), which works under `bun`, `tsc` and `bun build`.
- The **translation tables** are typed records in `core/src/ir-spec/tables.ts`:
  - `Record<Aggregation, …>` covers aggregations;
  - `Record<ScalarFunction, …>` covers scalar functions.

  The compiler rejects a missing or extra entry.
- The **section list** is not hand-maintained. Each section declares the constructs it covers in a marker line:

  ```
  <!-- section id="aggregate" covers="op:aggregate agg:*" -->
  ```

## 2. No drift between the types and the spec

| Guard | Catches |
|---|---|
| Type-level assertions in `ir.test.ts`: `MetricExpr["op"]` equals `IR_METRIC_OPS`, and likewise for row ops, predicates, modifiers and time transforms | A new IR node type without a runtime op list entry |
| `ir-spec.test.ts`: every key in `ALL_SPEC_KEYS` (built from the runtime lists) is covered by exactly one section, and no section covers an unknown key | A construct with no spec section, or a section for a removed construct |
| Typed table records | An aggregation or function without its SQL/MongoDB row |
| `ir-spec.test.ts`: every example (fenced ` ```json ir:<level> `) parses and passes `validateModel` against the Sales test model | Examples that no longer match the IR's shape |
| `ir-spec.test.ts`: `docs/reference/ir-spec.md` equals `renderIrSpec("all")` | A stale published reference (regenerate with `bun run gen:ir-spec`) |

## 3. Spec keys and selection

- A **spec key** names one construct:
  - `op:<op>`, for every node, predicate and modifier op;
  - `agg:<aggregation>`;
  - `fn:<function>`;
  - `transform:<kind>`;
  - `null:<semantics>`.
- `irSpecUsage(context)` walks every IR tree in the built context and collects the keys it uses:
  - metrics and their `null_semantics`;
  - calculation items, named filters and RLS predicates;
  - calculated fields;
  - visual measures and filters, and slicer defaults.
- `renderIrSpec(usage)` emits the always-on sections (how to read the IR; fields, bindings and joins), then every section whose `covers` intersects the usage, in spec order.
  - Aggregation and function tables include only the rows that are used.
  - `renderIrSpec("all")` renders everything, for the published reference.
- Output is deterministic: there is no clock, and section order and table order are fixed. Anchors are explicit (`<a id="…">`), so links don't depend on how a renderer slugifies headings.

## 4. Versioning

- `IR_SPEC_VERSION` is `"<IR_VERSION>.<revision>"`, currently `2.0` (2 since 2026-11-06, when `relative_period` bounds became optional).
  - The major part changes when the IR's meaning or shape changes. It always equals `IR_VERSION`.
  - The revision changes when the text is clarified without changing meaning, e.g. after benchmark review.
- `manifest.json` records `ir_spec: {version, sections: [ids]}` next to `ir_version`. A consumer can tell which constructs a context uses without reading the spec.

## 5. Content rules

- **Evaluation model, stated once:**
  - A metric is evaluated per cell of the answer: one row per combination of the question's grouping fields, under the question's filters (the *context*).
  - Grouping fields are filters too. This matters for `remove_filters` and `set_filter{replace}`, which follow DAX's model.
- **Aggregate first, then combine.** Each operand is computed per group in its own subquery or pipeline and joined on the group keys. Never join two fact tables before aggregating.
- **SQL** is ANSI-flavoured, with dialect notes where functions differ (date arithmetic, `PERCENTILE_CONT`, `GREATEST`).
- **MongoDB** uses aggregation-pipeline stages. A note marks features that need a minimum server version (`$median`/`$percentile` need 7.0, `$dateTrunc`/`$dateAdd` need 5.0).
- **`opaque`:**
  - Never invent logic.
  - Reuse `native_query` if the metric has one.
  - Otherwise query the BI tool with the original expression where that's possible.
  - Otherwise say the metric can't be answered reliably, and show its definition and original expression.
  - A `partial` IR follows the same rules for the whole metric.
- **`at_grain`** changes only the grouping. Filter behaviour is expressed separately: a Tableau `FIXED` that ignores dimension filters becomes `in_context{remove_filters}` around `at_grain` (plan 11).

## 6. Wiring

- `s2ac build` writes `<out>/ir-spec.md` with only the sections the build uses. It records the version and section IDs in `manifest.json`.
- The context builder (plan 7) takes over the file layout. The `supaboard` profile (ADR-14) inlines the same rendered text into a skill body.

## 7. Open

- Tighten sections after the benchmark (plan 10) shows where agents translate wrongly. Tracked as a plan 10 task.
