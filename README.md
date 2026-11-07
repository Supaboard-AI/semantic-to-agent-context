# semantic-to-agent-context

Turns the semantic layer of BI tools (Power BI, Metabase, Tableau, Looker) into compact, deterministic context that AI agents can use: business definitions, a structured metric IR with its spec, field bindings and any native queries the source already has. It also hands that context to Supaboard as one markdown file and turns BI dashboards into prompts that Supaboard's AI builds.

> **Status: early development.** The workspace, CLI, CI and `core` are in place: the canonical schema, the metric IR and its [spec](./docs/reference/ir-spec.md), driver contracts, validation and the shared passes. The shared driver kit is in place too: HTTP retries and rate limits, pagination, credentials, coverage helpers and the saved-sample test harness. No platform driver is implemented yet, so `build` only writes `manifest.json` and `ir-spec.md`. Progress is tracked in [docs/task-manager.md](./docs/task-manager.md).

**What it does not do:** connect to warehouses, run queries or write its own SQL. Agents generate queries at runtime from the metric IR and `ir-spec.md` ([ADR-5, ADR-8](./docs/architecture.md)).

## Requirements

- [Bun](https://bun.sh) 1.3.9 or later

## Usage

Create `s2ac.config.yaml`:

```yaml
version: 1
output:
  dir: ./context          # default: ./context, next to the config file
  profile: default        # default | supaboard
sources:
  - id: sales
    platform: power-bi
    path: ./models/Sales  # file input: a PBIP / TMDL folder
  - id: metabase
    platform: metabase
    url: https://metabase.example.com   # API input (https; http only for localhost)
    credentials:
      api_key: { env: METABASE_API_KEY }   # credentials are only ever env var references
```

Then run:

```sh
bun run s2ac build                 # or: bun run s2ac build --config path/to/config.yaml --out out/
bun run s2ac --help
```

Once published, the CLI will run with `bunx semantic-to-agent-context`.

## Development

```sh
bun install
bun run ci                 # typecheck, lint, tests and the determinism check, as CI runs them
```

| Script | What it does |
|---|---|
| `bun run typecheck` | `tsc` in strict mode over the whole workspace |
| `bun run lint` / `bun run fix` | Biome lint and format check / apply safe fixes |
| `bun test` | All tests |
| `bun run check:determinism` | Builds the CI config twice and byte-compares the output |
| `bun run gen:ir-spec` | Regenerates `docs/reference/ir-spec.md` after changing `core/src/ir-spec/` (a test fails while it is stale) |

## Repository layout

| Path | Package | Owns |
|---|---|---|
| `core/` | `@s2ac/core` | Canonical schema (Ossie superset), metric IR, driver contracts, validation, shared passes |
| `platforms/shared/` | `@s2ac/platforms-shared` | Shared driver kit: HTTP helpers, credentials, saved-sample harness, coverage helpers |
| `platforms/power-bi/` | `@s2ac/power-bi` | Power BI driver and DAX parser |
| `platforms/metabase/` | `@s2ac/metabase` | Metabase driver |
| `context-builder/` | `@s2ac/context-builder` | Markdown context, token budgets, `ir-spec.md`, `manifest.json` |
| `exporters/supaboard/` | `@s2ac/exporter-supaboard` | Supaboard hand-off (`supaboard-context.md`) and dashboard prompts |
| `cli/` | `semantic-to-agent-context` | The `s2ac` command: config loading and the build pipeline |
| `fixtures/` | | Saved sample inputs for offline tests (see [fixtures/README.md](./fixtures/README.md)) |
| `docs/` | | Research, architecture decisions and plans (start with [docs/README.md](./docs/README.md)) |

## License

[Apache-2.0](./LICENSE). Sample models under `fixtures/` keep their own licenses; see [NOTICE](./NOTICE).
