# Docs

Research and implementation plans for **semantic-to-agent-context**. The tool pulls the semantic layer out of BI tools (Power BI, Tableau, Metabase, …) and turns it into compact markdown that AI agents use as context. It is an independent project, and also the context and migration path into **Supaboard**: it loads context into Supaboard's agents and turns BI dashboards into prompts that Supaboard's AI builds.

## Architecture

```
platforms/power-bi ──┐
platforms/tableau  ──┼──▶ core (schema + metric IR) ◀── context-builder (budgeted markdown)
platforms/metabase ──┘                              ◀── exporters (Ossie YAML, ktx, …)
```

Each platform driver maps its raw data to the canonical schema in `core`, which is a superset of Apache Ossie. Shared, platform-independent steps run in `core`. There is no standalone normalizer. We ship meaning, not queries: each metric's IR plus `ir-spec.md`, and the consuming agent generates the query at runtime. See [architecture.md](./architecture.md) for the design and the decision log.

## Contents

| Path | What it covers |
|---|---|
| [viability.md](./viability.md) | **Start here.** Verdict, evidence, feasibility per layer, competitors, risks, v0 scope |
| [task-manager.md](./task-manager.md) | Checklist of every plan and its tasks, with Todo / In progress / Done status |
| [architecture.md](./architecture.md) | Packages, driver interface, core passes, and the decision log (ADRs) |
| [supaboard-asks.md](./supaboard-asks.md) | Ready-to-file asks for the Supaboard team, each with evidence and our workaround |
| [research/open-questions.md](./research/open-questions.md) | Answers to the plan 1 spikes: `getDefinition` on Pro, Mongo widgets, Supaboard API stability, Copilot folder, PBIR |
| [research/llm-context-evidence.md](./research/llm-context-evidence.md) | Whether semantic context improves LLM analytics; how to format and size it; output layout recommendations |
| [research/landscape-and-prior-art.md](./research/landscape-and-prior-art.md) | Standards (Apache Ossie/OSI, MetricFlow, Cube, LookML, Snowflake, …), competitors, OSS projects, differentiation |
| [research/competitors/ktx.md](./research/competitors/ktx.md) | Deep-dive on ktx (Kaelio), the closest OSS competitor: limitations, mitigation map, ideas to copy, threat signals |
| [research/supaboard-integration.md](./research/supaboard-integration.md) | How Supaboard's agents consume context today, the integration point, migration gaps, and the basis for ADR-9 to ADR-14 |
| [research/dax-parsers.md](./research/dax-parsers.md) | Survey of existing DAX parsers (none usable), and the parser scope for our own |
| [research/platforms/power-bi.md](./research/platforms/power-bi.md) | Power BI / Fabric extraction: getDefinition/TMDL, Scanner API, XMLA, Copilot artifacts |
| [research/platforms/tableau.md](./research/platforms/tableau.md) | Tableau extraction: Metadata API (GraphQL), `.tdsx` XML, VizQL Data Service, Pulse |
| [research/platforms/metabase.md](./research/platforms/metabase.md) | Metabase extraction: REST endpoints, models/metrics/Library, OSS vs Enterprise |
| [research/platforms/looker-and-others.md](./research/platforms/looker-and-others.md) | Looker, Omni, ThoughtSpot, Sigma, Superset, Qlik, plus a priority comparison table |
| [plans/](./plans) | Implementation plans for each package. Written: [core.md](./plans/core.md) (schema, metric IR, driver contracts, validation, passes), [ir-spec.md](./plans/ir-spec.md) (how the shipped IR spec is built and kept in sync) |
| [reference/ir-spec.md](./reference/ir-spec.md) | **Generated.** The full IR spec agents receive: every construct's meaning with SQL and MongoDB patterns. Regenerate with `bun run gen:ir-spec` |

Research notes cite their sources inline. Claims that couldn't be confirmed are marked *unverified*. Research date: 2026-10-13.
