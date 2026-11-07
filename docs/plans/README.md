# Implementation plans

Plans for each package go here. Written so far: [core.md](./core.md), [ir-spec.md](./ir-spec.md), [platforms.md](./platforms.md) (shared driver kit), [context-builder.md](./context-builder.md), [supaboard.md](./supaboard.md), [dashboard-prompt-spec.md](./dashboard-prompt-spec.md), [benchmark.md](./benchmark.md). Track their status and tasks in [../task-manager.md](../task-manager.md). The structure follows [../architecture.md](../architecture.md).

- [`core.md`](./core.md): the canonical schema (a superset of Ossie), the driver contracts (`PlatformDriver`, `SourceConfig`, `CoverageReport`), the target-neutral metric IR and its mapping to MetricFlow and Ossie, field bindings, validation, and the shared passes (merge, dedupe, conflicts, definitions, prune)
- [`platforms.md`](./platforms.md): the shared driver kit (`platforms/shared`: HTTP retry and pagination, credentials, saved-sample test harness, coverage helpers), plus one section per platform (Power BI, Metabase, Tableau, Looker). The Power BI section includes the DAX parser: grammar, AST, the test matrix, and the AST→IR mapping (see [../research/dax-parsers.md](../research/dax-parsers.md)). The Tableau section includes the Tableau calc parser
- [`ir-spec.md`](./ir-spec.md): the IR specification shipped to agents: construct semantics, SQL and MongoDB translation patterns, versioning, and generation from the `core` types
- [`context-builder.md`](./context-builder.md): output layout, file templates, worked examples, byte budgets, manifest, profiles; shaped and tested Metabase-first
- `exporters.md`: Ossie YAML and ktx outputs
- `supaboard.md`: the one-file hand-off (`supaboard-context.md`), the security report, and the `supaboard` output profile (ADR-9, 13, 14)
- [`dashboard-prompt-spec.md`](./dashboard-prompt-spec.md): one prompt per BI report for Supaboard's AI: its five sections, the chart vocabulary, layout on the 48-column grid, and versioning (ADR-11)
- `benchmark.md`: the evaluation harness. It shows the output helps, and measures IR → agent query → result accuracy on sample data (SQL and MongoDB)

See [../viability.md §7](../viability.md#7-recommended-scope-for-v0) for the v0 scope.
