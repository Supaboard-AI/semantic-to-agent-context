# Task manager

The single checklist for every plan in [plans/](./plans), based on [architecture.md](./architecture.md).

**How to use:**
- Set a plan's status in the board below.
- Tick tasks as they finish.
- A plan moves to ✅ Done only when all of its tasks are ticked.
- Add new tasks under the right plan. Don't start a separate list.

**Status legend:** ⬜ Todo · 🟡 In progress · ✅ Done · ⛔ Blocked (say why in the Notes column)

**Build order (set 2026-10-23):** finish plans 1 and 3 → plan 7 → plan 6. Metabase is the first platform working end to end, because it's the easiest win. Power BI (5), Tableau (11) and Looker (12) come after that.

## Board

| # | Plan | Status | Depends on | Phase | Notes |
|---|---|---|---|---|---|
| 0 | [Project setup](#0-project-setup) | ✅ Done | – | v0 | Metabase and Tableau samples moved to plans 6 and 11 |
| 1 | [Spikes and open questions](#1-spikes-and-open-questions) | ✅ Done | – | v0 | Questions answered in [research/open-questions.md](./research/open-questions.md); the Supaboard asks were closed without filing (2026-11-07) |
| 2 | [core](#2-core-planscoremd) | ✅ Done | 0 | v0 | [plans/core.md](./plans/core.md); wired into `s2ac build` |
| 3 | [ir-spec](#3-ir-spec-plansir-specmd) | ✅ Done | 2 | v0 | Spec written and wired into `s2ac build` ([reference](./reference/ir-spec.md)); the benchmark review moved to plan 10 |
| 4 | [platforms: shared driver kit](#4-platforms-shared-driver-kit-plansplatformsmd) | ✅ Done | 2 | v0 | [plans/platforms.md](./plans/platforms.md); `s2ac build` uses its context and secret guard |
| 5 | [platforms: Power BI](#5-platforms-power-bi) | ⛔ Blocked | 4 | v0 | [plans/platforms.md §10](./plans/platforms.md#10-power-bi-item-5); everything built and tested on saved samples 2026-11-12. Blocked only on confirming `getDefinition` against a real (Pro-only) Fabric tenant, which needs a tenant |
| 6 | [platforms: Metabase](#6-platforms-metabase) | ✅ Done | 4 | v0 | [plans/platforms.md §9](./plans/platforms.md#9-metabase-item-6); done 2026-11-07, including a real capture from Metabase 0.65 in Docker |
| 7 | [context-builder](#7-context-builder-planscontext-buildermd) | ✅ Done | 2, 3 | v0 | [plans/context-builder.md](./plans/context-builder.md); done 2026-10-23. Open questions in its §13 are settled with plan 6 |
| 8 | [supaboard](#8-supaboard-planssupaboardmd) | 🟡 In progress | 2, 3, 7 | v0 | [plans/supaboard.md](./plans/supaboard.md); **the hand-off is one markdown file, `supaboard-context.md`; no direct Supaboard connection** (2026-11-06; the bundle and `s2ac load` were removed). Known gaps and size limits done 2026-11-07. Next: the security report (plan 5's roles, RLS and OLS are in since 2026-11-12) |
| 9 | [dashboard-prompt-spec](#9-dashboard-prompt-spec-plansdashboard-prompt-specmd) | 🟡 In progress | 4, 8 | v1 | [plans/dashboard-prompt-spec.md](./plans/dashboard-prompt-spec.md); spec 1.0 and renderer built 2026-11-07. Next: a trial run in Supaboard (needs your workspace) |
| 10 | [benchmark](#10-benchmark-plansbenchmarkmd) | 🟡 In progress | 6, 7 | v0 | [plans/benchmark.md](./plans/benchmark.md); harness and 41 Metabase questions built 2026-10-23. Next: the first paid run |
| 11 | [platforms: Tableau](#11-platforms-tableau) | 🟡 In progress | 4 | v1 | [plans/platforms.md §11](./plans/platforms.md#11-tableau-item-11); files and API built and tested on a hand-written sample 2026-11-12. Left: a live check against a Tableau site, a redistributable Superstore, Pulse |
| 12 | [platforms: Looker](#12-platforms-looker) | ⬜ Todo | 4 | v1 | |
| 13 | [exporters: Ossie and ktx](#13-exporters-ossie-and-ktx-plansexportersmd) | ⬜ Todo | 2 | v2 | |
| 14 | [desktop app](#14-desktop-app) | 🟡 In progress | 5, 6, 8, 11 | v1 | Tauri app around `s2ac build` (README "Desktop app"); built 2026-12-01. Left: a click-through of the native window, installers per OS |

---

## 0. Project setup
- [x] Initialize Bun + TypeScript workspace (monorepo: `core`, `platforms/*`, `context-builder`, `exporters/*`, plus `cli`)
- [x] Lint, format and `tsconfig` strict mode (Biome 2.5, TypeScript 7)
- [x] `bun test` wiring plus a fixtures folder convention (`fixtures/<platform>/<sample>/`, enforced by `tests/fixtures-convention.test.ts`)
- [x] CI: typecheck, test, and a determinism check (build twice, then byte-compare the output) in `.github/workflows/ci.yml`
- [x] CLI skeleton (`s2ac build | load`, run with `bunx semantic-to-agent-context` once published), with config loading (`s2ac.config.yaml`)
- [x] Collect public Power BI sample models (PBIP/TMDL): `fixtures/power-bi/sales-pbip`, `fixtures/power-bi/bank-churn-directlake`. Metabase and Tableau samples moved to plans 6 and 11
- [x] LICENSE (Apache-2.0), NOTICE, CONTRIBUTING, root README

## 1. Spikes and open questions
Answers: [research/open-questions.md](./research/open-questions.md).
- [x] Does Fabric `getDefinition` work on Pro-only Power BI tenants? → plan 5. No capacity requirement is documented, but it needs **write** permission on the model; live confirmation moved to plan 5
- [x] Can MongoDB-backed query results become live Supaboard dashboard widgets? → plan 9. Yes, since Supaboard `3a545ff9` (2026-10-15): `query_mongo` results become widgets, and dashboard filters reach them as a `$match`. When this was answered on 2026-10-13, only `query_python` + `conn.run` worked
- [x] How stable is Supaboard's internal REST API, and can we pin a version? Review `docs/swagger.json` → plan 8. Unversioned, but routes are additive-only and swagger matches the router; pin a commit and probe `/docs/doc.json`
- [x] Format of the Power BI `Copilot/` folder (AI instructions, verified answers, AI data schema) → plan 5
- [x] Format of the Power BI report definition (PBIR / `report.json`) for visuals → plans 5 and 9. PBIR is the default, but both fixtures are PBIR-Legacy, so the driver needs both parsers
- [x] Re-check the drafted asks against the current Supaboard backend (2026-10-23, `4173592b`): ask 6 shipped, ask 5 wasn't needed, 7 asks are still open
- [x] File the 7 open Supaboard-side asks ([supaboard-asks.md](./supaboard-asks.md)): closed without filing (2026-11-07), since there is no direct Supaboard connection

## 2. core (`plans/core.md`)
- [x] Write `plans/core.md`
- [x] Canonical schema types, a superset of Ossie: model, datasets, fields, relationships, metrics, hierarchies, display folders, usage, certification, owner, `ai_context` (`core/src/model.ts`; slug IDs and `dataset.field` references in `ids.ts`)
- [x] Metric shape: `definition_en`, `native_query{language, dialect, text, origin}`, `expressions[]`, `ir`
- [x] Metric IR types: target-neutral ops, aggregations, structured filter predicates, context modifiers, grain, time, null semantics, `opaque` (`core/src/ir.ts`, `IR_VERSION` 2 since 2026-11-06: `relative_period` bounds became optional)
- [x] Data sources and bindings (ADR-10): `datasources[]`, `binding{…, status}`
- [x] Presentation types (ADR-11): reports → pages → visuals, slicers, parameters
- [x] Security types (ADR-13): roles, RLS predicates, OLS (no role members)
- [x] Driver contracts: `PlatformDriver` interface (`extract`, `normalize`, optional `extractPresentation` + `normalizePresentation`), `SourceConfig` (file vs API input), `DriverContext`, `RawBundle`, `NormalizeResult`, `CoverageReport`
- [x] Validation: required fields, broken references, well-formed IR (`validateModel`, plus metric reference cycles)
- [x] Pass: merge (multiple sources; datasets sharing a physical table)
- [x] Pass: dedupe (time-intelligence variants)
- [x] Pass: conflicts (the same term defined differently across tools; compared by physical binding)
- [x] Pass: definitions (deterministic English templates built from the IR)
- [x] Pass: prune (usage and certification policy, with the closure rule)
- [x] Mapping notes from the IR to MetricFlow metric types and Ossie ([plans/core.md §8](./plans/core.md#8-mapping-notes), `metricFlowType`)
- [x] Pipeline (`buildContext`) wired into `s2ac build`; `manifest.json` records `schema_version`, `ir_version` and per-source coverage

## 3. ir-spec (`plans/ir-spec.md`)
- [x] Write `plans/ir-spec.md`
- [x] Generate the spec from the `core` IR types, so the types and spec can't drift: compile-time list/type assertions, a coverage test (every construct in exactly one section), typed translation tables, validated examples, and a staleness test for [reference/ir-spec.md](./reference/ir-spec.md) (`bun run gen:ir-spec`)
- [x] One section per construct, giving its meaning plus SQL and MongoDB translation patterns (`core/src/ir-spec/spec.md`, 30 sections, 25 validated examples)
- [x] Include only the sections a given build uses (`irSpecUsage` → `renderIrSpec`; `s2ac build` writes `ir-spec.md`)
- [x] Versioning, recorded in `manifest.json` (`ir_spec: {version: "2.0", sections}`)
- [x] Rules for `opaque` metrics ("use the original; don't invent logic")

## 4. platforms: shared driver kit (`plans/platforms.md`)
Package: `platforms/shared`. It holds only shared helpers; the contracts are in `core` (item 2), and each platform's implementation is in its own item.
- [x] Write `plans/platforms.md` (shared kit; per-platform sections come with items 5, 6, 11 and 12)
- [x] Shared HTTP helpers: `fetch` retry and backoff (`Retry-After`, full jitter, idempotency rules, per-attempt timeouts), pagination (offset, GraphQL cursor, continuation token; loop guard), per-origin rate limiting (`http.ts`, `paginate.ts`, `rate-limit.ts`)
- [x] Credential loading from env or config (`requireSecret`/`optionalSecret`), never written to output: `SecretGuard` fails `s2ac build` before writing if a secret appears in any file
- [x] Move `cli/src/driver-context.ts` into the shared kit as `createDriverContext`, with the HTTP client as its `fetch`
- [x] Saved-sample test harness for `normalize` (`@s2ac/platforms-shared/testing`: `fakeContext`, `loadResponses`, `saveBundle`/`loadBundle`, `checkNormalize`, `runSample`, `golden`)
- [x] `CoverageReport` builder helpers and conventions (`CoverageCollector`: prefixed slug codes, default levels, HTTP and pagination entries, collapsed noise)

## 5. platforms: Power BI
[plans/platforms.md §10](./plans/platforms.md#10-power-bi-item-5). Built 2026-11-12 and tested on saved samples: two Microsoft PBIP models and a hand-written one (`fixtures/power-bi/synthetic`: Copilot, PBIR, native SQL, OLS).
### DAX parser (in `platforms/power-bi`, ADR-4)
- [x] Port the keyword and function list from Tabular Editor 2's `DAXLexer.g4` (MIT), with attribution
- [x] Hand-written lexer: case-insensitive, comments, string and identifier escaping
- [x] Recursive-descent / Pratt parser and AST types
- [x] Tests: literals and every reference form (`'T'[C]`, `T[C]`, `[M]`, escaping)
- [x] Tests: operators and precedence, `IN`, `NOT`
- [x] Tests: `VAR`/`RETURN` (nested), table constructors, row tuples
- [x] Tests: every function family (aggregation and iterators, filter modifiers, time intelligence, table, logical, text, math, information, calc-group, window)
- [x] Tests: query syntax (`EVALUATE`, `DEFINE`, `ORDER BY`, `START AT`)
- [x] Tests: error tolerance (reports the position, never crashes)
- [x] Regression fixtures: every measure in the sample models must parse
- [x] AST → IR mapping for the first patterns (plain aggregates, simple `CALCULATE` filters, `DIVIDE`, YTD); everything else becomes `opaque`
- [x] Map `DISTINCTCOUNT` faithfully: it counts BLANK as one value, while IR `count_distinct` skips empty values (`DISTINCTCOUNTNOBLANK` maps directly). Now `count_distinct` plus 1 when any row is empty; the hand-built Sales model uses the same form
- [x] Extend the AST → IR mapping (`ALL*`/`REMOVEFILTERS`, `USERELATIONSHIP`, other time intelligence, …)

### Driver
- [x] File input: parse a PBIP/TMDL folder
- [x] API input: Fabric `getDefinition` (TMDL), with 202 polling (the kit's `parseRetryAfter` and `Clock`), `Retry-After` and per-item coverage gaps (sensitivity-label block, `OperationNotSupportedForItem`, null definition)
- [ ] ⛔ Confirm `getDefinition` on a real Pro-only tenant, and document the write-permission requirement (least privilege: a dedicated principal with Contributor on the workspaces in scope). The requirement is documented in [platforms.md §10](./plans/platforms.md#10-power-bi-item-5); the live check needs a Fabric tenant we don't have
- [x] Fallback: Admin Scanner API (lossy, tenant-wide; record what it loses as coverage gaps). Its quota (500 requests/hour, 16 concurrent) is tighter than the kit's default, so wrap `ctx.fetch` with its own `RateLimiter` via `limitFetch`
- [x] Map to `core`: tables, columns, measures (DAX → IR via the parser above), relationships, hierarchies, calculation groups, perspectives, descriptions, display folders
- [x] Native SQL from M partitions (`Value.NativeQuery`, `Sql.Database` with `Query`) → `native_query`
- [x] Data sources and binding status from M sources, including Import-mode blockers
- [x] Harvest the `Copilot/` folder: `instructions.md` → `ai_context`, `schema.json` synonyms and visibility, example prompts; verified answers kept opaque and reported as a gap
- [x] Synonyms fallback from `cultures/*.tmdl` `linguisticMetadata` (only `Authored`/`Generated` terms; drop `Suggested`)
- [x] Add a fixture with a `Copilot/` folder (`fixtures/power-bi/synthetic`, hand-written)
- [x] Noise filtering: hidden and helper objects, auto date tables, GUIDs and annotations
- [x] Security: roles, RLS DAX filters, OLS
- [x] Render calculation groups and parameters in the context builder's domain file, and drop their `context.not_rendered` coverage entries ([context-builder.md §12](./plans/context-builder.md#12-build-order))
- [x] `extractPresentation`: reports, pages, visuals, for both PBIR (`definition/` folder) and PBIR-Legacy (`report.json`), normalized to one visual spec
- [x] Add a PBIR-format report fixture (both current fixtures are PBIR-Legacy): in `fixtures/power-bi/synthetic`
- [x] Saved-sample tests on `fixtures/power-bi/sales-pbip` and `bank-churn-directlake` (and `synthetic`), each with a `normalized.golden.json`

## 6. platforms: Metabase
- [x] Write the Metabase section of `plans/platforms.md` (§9)
- [x] API input: database metadata, models, metrics, segments, questions that use a metric; responses trimmed at the door
- [x] API input: measures and glossary (0.59+ Data Studio). Measures are stored only as MBQL 5, so a one-stage MBQL 5 → legacy reader maps them to metrics, compiled like cards; glossary terms → `model.glossary`. A 404 on both becomes one `mb.no_data_studio` note. Shapes come from Metabase master and haven't been checked on a real instance yet
- [x] Domains (decided 2026-11-07: by database, not collections): a source with several databases sets `domain` per database; the context builder writes one domain file per domain (`domains/<model>/<domain>.md`). Collections stay a certification signal only
- [x] Compile MBQL with `/api/dataset/native` → `native_query (bi_compiled)`
- [x] Native metrics and models (SQL and MongoDB pipelines) → `native_query (source)`
- [x] Test the MongoDB path on a sample (`mongo.test.ts`: compiled pipelines, native pipeline metrics, `collection`)
- [x] First run on a real instance (Metabase Cloud, 2026-10-23: 3 databases, 30 tables, 39 cards). The card list came back as MBQL 5 and `?legacy-mbql=true` worked; worked examples moved to their own files after the domain file went over budget
- [x] Re-read only the MBQL 5 cards that need legacy MBQL (metrics, models, questions that use a metric)
- [x] Map relative-date filters (`time-interval`) to the new IR predicate `relative_period` (core, IR spec section, Metabase mapping); both metrics on the first real instance now map completely
- [x] Map `relative-datetime` comparisons and `relative-time-interval` (offset windows) as well. `relative_period` `start`/`end` are now optional (open-ended ranges), so `IR_VERSION` went to 2; `relative-time-interval` maps only when both units match
- [x] Map to `core`, including semantic types, foreign keys and descriptions; legacy MBQL → IR (`mbql.ts`)
- [x] Data sources and bindings
- [x] `extractPresentation`: dashboards → reports, tabs → pages, dashcards → visuals, dashboard filters → slicers. References resolve through new field origin keys (`field:<id>`, `column:<name>`)
- [x] Capture script (`scripts/capture-metabase.ts`: trims with the driver's own functions, scrubs hosts) and a hand-written sample in `fixtures/metabase/sample-database/`
- [x] Real capture (2026-11-07): Metabase `v0.65.3.4` in Docker (`scripts/metabase-docker-sample.ts` → `fixtures/metabase/docker-sample/`, replayed by `docker-sample.test.ts` with a golden). The Cloud instance in `s2ac.config.yaml` was suspended. It found and fixed: segments stored as MBQL 5, `in`/`not-in` filters, sort by aggregation `lib/uuid`, multi-stage dashboard cards (first stage kept, `later_stages` coverage). 0.65 refuses native metric cards and filters inside measures. The hand-written sample stays as the canonical fixture
- [x] Saved-sample tests on the Metabase sample DB; the normalized model matches plan 7's `metabase-sample` fixture, and `s2ac build` runs end to end on it
- [x] Model-level glossary: `SemanticModel.glossary` (`{term, definition, synonyms}`), rendered as "Business terms" in `glossary.md`
- [x] `Field.sample_values` (decided 2026-11-07: personal data is fine in a migration tool): up to 20 values per `list` field from `/api/field/:id/values`, rendered as `values: …` in the entity notes; more becomes a `values_capped` note

## 7. context-builder (`plans/context-builder.md`)
- [x] Write `plans/context-builder.md` (Metabase-first)
- [x] Metabase Sample Database canonical fixture (`core/src/testing/metabase-sample.ts`), also the target for plan 6's driver
- [x] `renderContext` + layout: `INDEX.md`, `domains/`, `entities/`, `metrics/`, `glossary.md`, `ir-spec.md`, `manifest.json`; move `ir-spec.md` and manifest rendering out of `build.ts`
- [x] Templates for each file type (stable slug anchors, compact tables)
- [x] Core helpers: export prune's metric ranking and a per-tree `irSpecUsage`
- [x] Byte budgets with estimated tokens; over budget fails the build and lists every file
- [x] Deterministic ordering and byte-identical output; golden tests (`bun run gen:golden`)
- [x] `manifest.json` `files[]`: paths, kinds, IDs, sha256, bytes, estimated tokens (versions and coverage are already written)
- [x] Worked examples next to tricky metrics (1–3 per domain, from verified queries)
- [x] Render `context.conflicts` and `context.shared_entities` from core's merge and conflicts passes
- [x] Render metric variants under their base metric (from the dedupe pass)
- [x] Target profiles (`default` and `supaboard` budgets and titles; the bundle side is plan 8)
- [x] Power BI-only constructs (calculation groups, parameters): a `context.not_rendered` coverage entry, so the gap shows in the manifest (rendering them is a plan 5 task)
- [x] Write every output file through `build`'s file map, so the secret guard checks it before anything is written (plan 4; already how `build.ts` works, and `renderContext` keeps it)

## 8. supaboard (`plans/supaboard.md`)
- [x] Write `plans/supaboard.md`
- [x] `supaboard` output profile (ADR-14): pinned budget, self-contained metric docs, no "glossary" in titles
- [x] One-file hand-off: `supaboard-context.md`, the whole tree as one markdown file (`renderMarkdown`, written by `s2ac build` with the `supaboard` profile; golden test)
- [x] Remove the bundle, `bindings.yaml` and `s2ac load` (2026-11-06; no direct Supaboard connection)
- [x] Known gaps part in `supaboard-context.md`: migration blockers (unbound and BI-only datasets, Import mode, unreachable metrics, coverage gaps), 2026-11-07
- [x] Size limit: Supaboard's knowledge caps (1 MB, 500 chunks); a too-big context becomes `supaboard-context/` with one file per topic and an `INDEX.md` (2026-11-07)
- [x] Security part in `supaboard-context.md` (ADR-13, `security.ts`): suggested `denied_tables`/`denied_columns` from OLS, scope notes for fixed row filters, a manual checklist for user-dependent ones; role names only (2026-11-12)

## 9. dashboard-prompt-spec (`plans/dashboard-prompt-spec.md`)
- [x] Write `plans/dashboard-prompt-spec.md`, defining all five sections (header, grounding, widgets, manual steps, done-when), with an example (2026-11-07; one prompt per report, one tab per page)
- [x] Visual-type → chart-intent vocabulary, plus layout rescaling to the 48-column grid
- [x] Deterministic template renderer → `dashboards/<source>/<report>.prompt.md` (`renderDashboardPrompts`)
- [x] Mongo-bound visuals: the prompt tells the AI to build the widget with `query_mongo` and to add the page's filters with `add_filter`, which reach Mongo widgets as a `$match` (Supaboard `3a545ff9`)
- [x] Spec versioning in `manifest.json` (`dashboard_prompt_spec`)
- [x] ~~Post-build verification over REST~~: dropped with the direct connection; the prompt's "Done when" has the AI check its own result with `get_dashboard` and `screenshot_dashboard`
- [ ] Trial run: build 3–5 sample dashboards with Supaboard's AI, measure fidelity, then tune the template

## 10. benchmark (`plans/benchmark.md`)
- [x] Write `plans/benchmark.md`
- [x] Metabase question set v1: 41 questions in 7 categories (`benchmark/questions/metabase-sample.yaml`), gold SQL checked against Metabase's compiled SQL for every metric that has it
- [ ] Grow the question sets to 50–100 per sample model
- [x] Conditions: schema only vs schema + `INDEX.md` vs the full tree (`read_context_file`)
- [x] IR → agent-written query → result accuracy on DuckDB (synthetic data in the Sample Database's schema, seeded); the offline parts run in CI
- [ ] A local MongoDB condition
- [x] Model access through OpenRouter or Vercel AI Gateway (Anthropic and OpenAI models, one OpenAI-compatible client)
- [ ] Run (`bun run bench --gateway … --model …`, costs money) and report accuracy, tokens and latency; then add a second sample model
- [ ] Supaboard condition: answers from a Supaboard agent given `supaboard-context.md`, against one without it
- [ ] Publish the results
- [ ] Review the IR spec with the results and tighten unclear sections (moved from plan 3; bump the `IR_SPEC_VERSION` revision)

## 11. platforms: Tableau
[plans/platforms.md §11](./plans/platforms.md#11-tableau-item-11). Built 2026-11-12 and tested on a hand-written sample (`fixtures/tableau/synthetic`).
- [x] Tableau calculation parser (hand-written; LOD, table calcs → `opaque`)
- [x] Map `FIXED` LODs as `in_context{remove_filters}` around `at_grain{fixed}`, since `FIXED` ignores dimension filters that aren't context filters (see the IR spec, `at_grain`)
- [x] Metadata API (GraphQL): certifications, descriptions (inherited too), project, usage, user references; partial results (`errors[]` in a 200) → `metadata_partial`. Fields, calcs and relationships come from the XML, which has everything the Metadata API has and more
- [x] `.tdsx` download and XML parse: relationships, joins, parameters (`.twbx` too; zips read without a new dependency, `readBytes` added to the kit)
- [x] Deduplicate embedded datasources (`sqlproxy` references and direct-connect copies; their workbook-local calcs join the published source)
- [x] Custom SQL → `native_query`
- [x] Data sources and bindings, security (user filters → an "All users" role with dynamic row filters)
- [x] `extractPresentation`: workbooks, dashboards, worksheets
- [ ] Confirm the REST and Metadata API shapes on a real Tableau Cloud or Server site (PAT sign-in, downloads, the GraphQL query), and the unverified XML details (`unique-key` on relationship end points, zone units)
- [ ] Optional: Pulse metric definitions
- [ ] Find a redistributable Superstore (`.tdsx`/`.twbx`) or other Tableau sample, record its license, add it under `fixtures/tableau/`
- [x] Saved-sample tests on a hand-written Superstore-like sample (`fixtures/tableau/synthetic`); repeat on Superstore once it is found

## 12. platforms: Looker
- [ ] LookML repo parse: views, explores, joins, measures; resolve `extends` and refinements
- [ ] API 4.0 `lookml_model_explore` (resolved fields, `times_used`)
- [ ] LookML `sql:` → `native_query`
- [ ] Usage signals for pruning (query counts, favourites)
- [ ] `extractPresentation`: dashboards and looks
- [ ] Saved-sample tests

## 13. exporters: Ossie and ktx (`plans/exporters.md`)
- [ ] Write `plans/exporters.md`
- [ ] Ossie YAML export: core entities, plus BI extensions in `custom_extensions`
- [ ] Validate against the Ossie JSON schema
- [ ] ktx semantic YAML and wiki export
- [ ] Consider contributing Power BI, Tableau and Metabase → Ossie converters upstream

## 14. Desktop app
Tauri 2 app in `desktop/` wrapping the CLI as a sidecar (`bun build --compile`). The benchmark is left out.
- [x] Connector cards for Metabase, Power BI and Tableau: setup guide on the left, form on the right, files or server where both exist (`desktop/ui/connectors.js`)
- [x] Several sources per run; the output is always the context folder (`default` profile, decided 2026-12-01)
- [x] Run: a temporary JSON config, secrets only as environment variables, log lines streamed to the window, cancel (`desktop/src-tauri/src/main.rs`)
- [x] Plain-English progress and errors from the engine's lines (`desktop/ui/humanize.js`, with `humanize.test.js`), raw lines under "Technical details"
- [x] Save the output as a `.zip`
- [x] Live test against a local Metabase v0.65.3.4 in Docker (2026-12-01): `cargo test -- --ignored` in `desktop/src-tauri` runs the app's config → engine → zip path (needs `METABASE_URL`/`METABASE_API_KEY`). It found free-text list fields (FEEDBACK.BODY) blowing the entity budget; fixed in the Metabase driver (`values_free_text`)
- [x] The real UI against the local Metabase (2026-12-01), in a browser with a bridge that does what `main.rs` does (same config, the compiled engine, secrets in env only): empty key caught before running, wrong key → the 401 message with the form kept, a full run → summary and a saved zip (26 files, no key in the zip or config), cancel mid-run. Fixed: the run view re-rendered on every log line, swapping the Cancel button under the pointer and closing "Technical details"; now only the log updates
- [ ] Click through the native window once (macOS automation isn't available to the agent): only the Tauri glue is left (`invoke`, the `build-log` event, the native save dialog)
- [ ] Installers for macOS, Windows and Linux in CI (engine per target with `bun build --compile --target`), code signing
