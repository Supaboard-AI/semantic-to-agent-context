# Contributing

## Setup

```sh
bun install
bun run ci
```

`bun run ci` runs exactly what CI runs: typecheck, Biome lint and format check, tests and the determinism check. It must pass before you open a pull request.

## Ground rules

These come from the decisions in [docs/architecture.md](./docs/architecture.md). Read it before changing how a package works.

- **Deterministic output (ADR-6).** The same input must produce byte-identical output. No timestamps, random values, absolute paths, locale-dependent sorting or unordered iteration in anything we write. Use `stableStringify` from `@s2ac/core` for JSON. CI builds twice and compares the bytes.
- **No LLM in the build path (ADR-6).**
- **Semantic layer only (ADR-5, ADR-8).** Don't add warehouse connections, query execution or our own SQL generation. Metrics ship as IR plus the original expression and any native query the source already has.
- **No secrets, ever.** Credentials come only from environment variables referenced in the config (`{ env: NAME }`). Never write them to output, logs, fixtures or test snapshots. Data sources record `secrets: none`.
- **Small dependency footprint (ADR-7).** Prefer Bun built-ins (`fetch`, `Bun.file`, `Bun.YAML`, `bun:test`). No vendor SDKs. Pin exact versions (`bunfig.toml` sets `exact = true`).
- **Package boundaries.** Platforms and exporters depend only on `core` (and platforms on `platforms/shared`), never on each other. Platform-specific code stays in its platform folder; shared logic goes in a `core` pass.
- **Every driver's `normalize` is pure** and is tested offline against `fixtures/<platform>/<sample>/`. See [fixtures/README.md](./fixtures/README.md) before adding a sample.
- **Drivers use the shared kit.** Do I/O only through `DriverContext`, build coverage with `CoverageCollector`, and test `normalize` offline with `checkNormalize`/`runSample` from `@s2ac/platforms-shared/testing`, which fail on impure, nondeterministic or secret-leaking output ([docs/plans/platforms.md](./docs/plans/platforms.md)). Regenerate golden files with `S2AC_UPDATE_GOLDEN=1 bun test`.
- **Changing the metric IR means changing its spec.** Every IR construct needs exactly one section in `core/src/ir-spec/spec.md`, and tests fail until it has one. A change in meaning bumps `IR_VERSION`; a wording fix bumps the revision in `IR_SPEC_VERSION`. Run `bun run gen:ir-spec` afterwards ([docs/plans/ir-spec.md](./docs/plans/ir-spec.md)).

## Code style

- TypeScript in strict mode, ESM, run directly by Bun (no build step).
- Biome formats and lints. Run `bun run fix` to apply safe fixes.
- Tests sit next to the code as `*.test.ts`. Cross-package checks live in `tests/`.

## Tracking work

[docs/task-manager.md](./docs/task-manager.md) is the single checklist. Tick tasks as they land and update the plan's status on the board. Add new tasks under the right plan instead of starting a separate list.

## License

By contributing you agree that your contributions are licensed under the [Apache License 2.0](./LICENSE).
