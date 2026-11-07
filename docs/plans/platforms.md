# Plan: `platforms`

**Status:** shared driver kit implemented (2026-10-17). Tracks [task-manager.md item 4](../task-manager.md#4-platforms-shared-driver-kit-plansplatformsmd). The per-platform sections (§8) are written with items 5, 6, 11 and 12.
**Packages:** `@s2ac/platforms-shared` (`platforms/shared/src`) and one `@s2ac/<platform>` package per driver.

Every platform driver implements `PlatformDriver` from `core` (ADR-1, [core.md §5](./core.md#5-driver-contracts-driverts)). The shared kit holds what more than one driver needs and nothing platform-specific:
- the real `DriverContext`, with an HTTP client that retries, backs off and rate-limits;
- pagination;
- credential helpers and the secret-leak guard;
- coverage-report helpers;
- the saved-sample test harness.

The contracts stay in `core`, so `core` keeps no I/O and the kit can depend on it.

## 1. Modules

| File | Contents |
|---|---|
| `context.ts` | `createDriverContext`: the real `DriverContext` the CLI hands to drivers |
| `http.ts` | `createHttpFetch` (retry, backoff, timeouts, rate limiting), `parseRetryAfter`, `HttpError`, `fetchJson` |
| `rate-limit.ts` | `RateLimiter`: a token bucket plus a concurrency cap, per origin |
| `clock.ts` | `Clock` (`now`, `sleep`), so tests run without real waits |
| `paginate.ts` | `collectPages` and adapters for offset, cursor (GraphQL `pageInfo`) and continuation-token APIs |
| `credentials.ts` | `requireSecret`, `optionalSecret`, `CredentialError`, `SecretGuard` |
| `coverage.ts` | `CoverageCollector`: prefixed codes, default levels, HTTP and pagination entries, collapsing noise |
| `testing/` | Exported as `@s2ac/platforms-shared/testing`: `fakeContext`, `loadResponses`, `saveBundle`/`loadBundle`, `checkNormalize`, `runSample`, `golden` |

## 2. The real `DriverContext` (`context.ts`)

`createDriverContext({env, fetch, http, clock})` returns a `KitDriverContext`, which is `DriverContext` plus a `SecretGuard`:
- `secret(ref)` reads the environment variable named in the config. An empty variable counts as unset. Every value handed out is registered with the guard.
- `fetch` is `createHttpFetch(globalThis.fetch, …)` (§3).
- `log` is where drivers send progress lines (`ctx.log?.(…)`); the CLI prints them to stderr, prefixed with the source ID. With `verbose: true` (`s2ac build --verbose`) every HTTP attempt is logged too, as `GET <url without query or user info> → <status> (<ms>)`. Headers and bodies are never logged.
- `readFile` and `listFiles` read the local file system. `listFiles` returns sorted `/`-separated relative paths, so drivers see the same order on every OS.

The CLI builds one context per run. Tests pass `fakeContext` instead (§7).

## 3. HTTP (`http.ts`, `rate-limit.ts`)

Each request goes through one loop: wait for the origin's rate limiter, send with a per-attempt timeout, then decide whether to retry.

**What is retried:**

| Outcome | Methods retried | Why |
|---|---|---|
| 429 Too Many Requests, 503 Service Unavailable | Every method | The server says it did not process the request |
| 408, 500, 502, 504, network error, attempt timeout | Idempotent only: GET, HEAD, OPTIONS, PUT, DELETE | A POST may have run; drivers that POST a read-only call (Fabric `getDefinition`) still get the 429/503 retries |
| Any other status | Never | Returned to the driver as is |
| Caller abort (`init.signal`) | Never | Rethrown immediately, also while waiting |

**How long to wait:**
- If the response has `Retry-After` (seconds or an HTTP date), wait exactly that long. A 429's wait also **pauses the whole origin**, so concurrent requests don't keep hitting a throttled API.
- If `Retry-After` asks for more than `maxRetryAfterMs` (default 2 minutes), stop and return the response. The driver records a coverage gap instead of hanging the build.
- Otherwise use exponential backoff with full jitter: a random wait up to `min(maxDelayMs, baseDelayMs × 2^(attempt−1))`. Defaults: 4 attempts, 500 ms base, 30 s cap.
- Jitter is the only randomness in the kit. It affects timing, never output (ADR-6).

**Other rules:**
- Each attempt has its own timeout (default 60 s), combined with the caller's signal.
- The request is cloned for each attempt, so a body can be resent.
- The body of a response that will be retried is cancelled, so connections aren't leaked.
- **Rate limits** are per origin: a token bucket (default 10 requests per second, burst 10) plus a concurrency cap (default 4). Waiters are served first in, first out. `limits(origin)` overrides the defaults for one origin. A driver with a documented quota tighter than the defaults (e.g. the Power BI Scanner API: 500 requests per hour, 16 concurrent) wraps `ctx.fetch` in its own `RateLimiter` with `limitFetch`.
- `HttpError` carries the method, status and a redacted URL (no user info, query string or fragment, via `core`'s `redactUrls`). It never includes the response body, which might echo a token or personal data.
- `fetchJson(fetch, url, init)` sends the request, throws `HttpError` unless the status is 2xx, and parses the JSON.
- Long-running operations (Fabric 202 + `Location`, Scanner `scanStatus`) are polled by the Power BI driver (plan 5), using `parseRetryAfter` and the context's clock.

## 4. Pagination (`paginate.ts`)

`collectPages(fetchPage, {maxPages, maxItems})` calls `fetchPage(cursor)` until there is no next cursor and returns `{items, pages, complete}`.
- `complete: false` means a limit stopped it early. The driver records a `partial` coverage entry with `coverage.pagination(...)`. It is never silent.
- A cursor seen twice throws `PaginationError`, so a server that ignores the cursor can't loop the build forever.
- An empty page ends the walk, even if it carries a next cursor.

Adapters turn each API's page shape into `{items, next}`:

| Adapter | API shape | Used by |
|---|---|---|
| `offsetPage(offset, limit, items, total?)` | `limit`/`offset`, optional `total` | Metabase lists that page |
| `relayPage(connection)` | GraphQL `{nodes, pageInfo: {hasNextPage, endCursor}}` | Tableau Metadata API |
| `continuationPage(body)` | `{value, continuationToken, continuationUri}` | Fabric REST |

## 5. Credentials (`credentials.ts`)

The config only holds references (`credentials: {token: {env: VAR}}`). Inline values are rejected when the config is loaded.
- `requireSecret(ctx, source, name)` returns the value or throws `CredentialError`. The error names the source, the credential key and the environment variable, never a value.
- `optionalSecret(ctx, source, name)` returns `undefined` when the key isn't configured or the variable is unset.
- Bun loads `.env` from the working directory automatically, so users can keep variables there. The tool never reads `.env` itself.
- **Secret guard.** Every value `ctx.secret` returns is registered. Before writing any output file, `s2ac build` calls `guard.assertClean(text, file)`. If a registered value (as is, or URL-encoded) appears in the text, the build fails and names the variable. Values shorter than 4 characters are ignored, to avoid false positives on trivial strings.

## 6. Coverage (`coverage.ts`)

`new CoverageCollector(prefix)` collects entries for `RawBundle.gaps` (extract) or `NormalizeResult.report` (normalize).

**Conventions:**
- **Codes** are `<prefix>.<slug>`. Prefixes: `pbi` (Power BI), `mb` (Metabase), `tab` (Tableau), `looker`. Drivers pass the slug; the collector adds the prefix and rejects anything that isn't a slug. Codes are stable: tests and the migration-blocker report match on them.
- **Default level per kind:**

  | Kind | Level | Use for |
  |---|---|---|
  | `skipped` | info | Noise left out on purpose: hidden helper objects, auto date tables |
  | `note` | info | Informational |
  | `unmapped` | warning | Objects we read but couldn't map (e.g. DAX that becomes `opaque`) |
  | `partial` | warning | Objects or lists read only in part: truncated pages, failed sub-requests |
  | `permission` | warning | Objects the credential can't see (401/403) |
  | `unsupported` | warning | Platform features we don't handle yet |
  | `blocker` | error | Things that stop a migration (ADR-10), e.g. Import-mode tables with no reachable source |

  `pruned` is reserved for `core`'s prune pass; drivers can't add it.
- **One entry per object**, named by its display name, with an `id` when the object becomes a model entity.
- **Messages** say what happened and what to do. They contain no secrets, people, e-mails or response bodies. `coverageReport` in `core` also strips query strings and user info from URLs.
- **Noise collapses.** When more than 10 `skipped` entries share a code and object type, they become one entry: "`N` objects: first five names, … (+k more)".
- `collector.httpError(error, object)` maps an error: 401/403 → `permission`, 404 → `partial` ("not found"), any other `HttpError` or network error → `partial` with the status.
- Identical entries are kept once. `entries()` returns them sorted with `sortCoverage`; `report(model)` wraps `core`'s `coverageReport`, so counts always match the model.

## 7. Saved-sample test harness (`testing/`)

`normalize` is pure, so most driver tests run on saved inputs with no network:
- **`fakeContext({files, responses, env})`** is an in-memory `DriverContext`. `responses` maps `"GET <url>"` to a saved response (status, headers, JSON or text body) or a function. Requests with a body (several POSTs to one URL) fall back to `"POST <url> body:<hash>"`, where `bodyKey(text)` is the first 16 hex digits of the body's SHA-256. An unsaved request throws `offline: no saved response for …`, so a test can never reach the network. `ctx.requests` lists what was called, in order.
- **`loadResponses(dir)`** reads `responses.json` (an index from `"METHOD url"` to a body file) for captured API samples such as `fixtures/metabase/<sample>/`. Captured responses are scrubbed of hostnames, users and e-mails before they are committed.
- **`saveBundle(file, raw)` / `loadBundle(file)`** store a `RawBundle` as stable JSON, so one extraction can be replayed through `normalize` many times.
- **`checkNormalize(driver, raw, {secrets})`** runs `normalize` and returns a list of problems (empty means it passed):
  - the bundle isn't JSON-serialisable (`normalize` always runs on a JSON round-tripped copy, so it sees exactly what a saved sample replays);
  - `normalize` mutated its input;
  - it isn't deterministic: two runs give different bytes;
  - it isn't pure: it called `fetch`, `Date.now`, `Math.random` or `crypto.randomUUID` (these are trapped while it runs; best effort, so a `new Date()` isn't caught, but the determinism check usually is);
  - it returned a promise;
  - the model's ID or platform doesn't match the bundle, or `validateModel` reports errors;
  - the report's counts don't match the model, or its entries aren't sorted;
  - a given secret appears in the output.
- **`runSample(driver, source, ctx)`** runs `extract` against an offline context, then `checkNormalize`, and does the same for `extractPresentation`/`normalizePresentation` when the driver has them.
- **`golden(file, actual)`** returns the committed golden file's text for `expect(actual).toBe(...)`. With `S2AC_UPDATE_GOLDEN=1` it rewrites the file instead. Golden files are stable JSON next to the sample, so changes show up in review.

## 8. Platform drivers

Written with each driver's item:
- Power BI (item 5): file input (PBIP/TMDL), Fabric `getDefinition`, Scanner fallback, the DAX parser and its AST → IR mapping, `Copilot/`, presentation (PBIR and PBIR-Legacy).
- Metabase (item 6): [§9](#9-metabase-item-6).
- Tableau (item 11), including the Tableau calc parser.
- Looker (item 12).

## 9. Metabase (item 6)

**Package:** `@s2ac/metabase` (`platforms/metabase/src`: `api.ts`, `extract.ts`, `mbql.ts`, `normalize.ts`). **Status:** done 2026-11-07. v0 implemented 2026-10-23; Data Studio, presentation, relative dates and the Mongo test added 2026-11-06; field values, domains by database and a real capture from Metabase 0.65 in Docker added 2026-11-07. Tested on a hand-written sample; one run against Metabase Cloud (2026-10-23). Research: [research/platforms/metabase.md](../research/platforms/metabase.md).

Metabase is the first platform working end to end (build order, 2026-10-23). The target is plan 7's hand-built fixture, `core/src/testing/metabase-sample.ts`: the driver's model for the Sample Database must equal it.

### Input and auth
- **API input only** in v0: `url` is the Metabase base URL, and `credentials.api_key` names the variable holding an API key, sent as `x-api-key`. API keys work on OSS and paid plans; use a dedicated group with data-model read access.
- Serialization YAML (Pro/Enterprise) as file input comes later, when a customer needs it.

### Requests

| Request | For | Notes |
|---|---|---|
| `GET /api/database` | Data sources | `{data, total}`; a bare array on old versions is accepted |
| `GET /api/database/:id/metadata` | Tables, fields, foreign keys | One per database. A failure becomes a coverage gap and the other databases still load |
| `GET /api/field/:id/values` | `Field.sample_values` | Only fields with `has_field_values: "list"` on visible tables; sensitive and retired fields are never asked for. At most 20 values kept, as text; more becomes a `values_capped` note |
| `GET /api/segment` | Named filters | |
| `GET /api/card?f=all` | Metrics, models, questions | Archived cards are dropped |
| `GET /api/measure` | Data Studio measures (0.59+) | Bare array, unarchived. Definitions are MBQL 5 only |
| `GET /api/glossary` | Glossary terms (0.59+) | `{data, can_write}`; creators dropped. A 404 on both Data Studio calls is one `no_data_studio` note |
| `GET /api/card/:id?legacy-mbql=true` | MBQL 4 for a card stored as MBQL 5 | Only metrics, models, and questions that aggregate a metric card |
| `POST /api/dataset/native` | Compiled SQL (or a Mongo pipeline) for an MBQL card or a measure | Read-only despite the POST; the kit retries it only on 429/503 |
| `GET /api/dashboard`, `GET /api/dashboard/:id` | `extractPresentation` | Archived dashboards skipped; parameter defaults and text-card text dropped |

### Privacy: trim at the door
Every response passes through a trim function (`api.ts`) that keeps only the fields the driver uses. That drops creators and their e-mails and database `details` (which hold connection secrets). **Field values are kept** (decided 2026-11-07: this is a migration tool, so carrying real values is fine): up to 20 per `list` field, as `Field.sample_values`. The capture script (below) uses the same trim functions, so a captured sample can't hold more than the driver keeps, and it replaces field values with `value 1…n` unless run with `--keep-values`, because samples are committed.

### Mapping

| Metabase | Canonical | Rules |
|---|---|---|
| Database | `DataSource` | ID from the name. `kind` from `engine` (`bigquery-cloud-sdk` → `bigquery`, `mongo` → `mongodb`, unknown engines → `unknown`). `host` and `dbname` are kept; everything else in `details` is never read. Mode `direct` |
| Table | `Dataset` | Name from `display_name`. Role from `entity_type`: transaction and event tables → `fact`; user, product, company and subscription tables → `dimension`; others → `unknown`. Bound to `<schema>.<table>` |
| Field | `Field` | Source column order (`position`). `base_type` → datatype; date and datetime fields are time dimensions. `semantic_type` kept verbatim. `details-only` → hidden; `sensitive` and `retired` are left out, with a `skipped` entry |
| `type/PK` field | `primary_key` | |
| `fk_target_field_id` | `Relationship` | Many-to-one, active. ID from `<dataset> <field>` |
| Segment | `NamedFilter` | MBQL filter → IR predicate |
| Card `type: "model"` | `Dataset` | Columns from `result_metadata`. A native model keeps its SQL as `native_query` (`source`) and is unbound on its data source; an MBQL model gets its compiled query (`bi_compiled`) |
| Card `type: "metric"` | `Metric` | IR from MBQL (below). Compiled query as `native_query` (`bi_compiled`). The MBQL query, as JSON, in `expressions`. A native SQL metric is `opaque` and keeps its SQL as `native_query` (`source`). Datatype and format (`currency`, `percent`) from `result_metadata` |
| Card `type: "question"` | `VerifiedQuery` | Only questions that aggregate a metric card (`["metric", id]`): they are worked examples of a known metric. Others are counted in one `note` |
| Measure (0.59+) | `Metric` | Origin `measure:<id>`. MBQL 5 definition read as legacy (one stage on a table; otherwise opaque, `mbql5`), then mapped like a metric card. IDs are allocated after metric cards, so existing IDs don't move |
| Glossary term (0.59+) | `GlossaryTerm` in `model.glossary` | Origin `glossary:<id>`; no synonyms in Metabase |
| Dashboard | `Report` | Tabs → pages (by position; one page named after the dashboard without tabs). Dashcard → `Visual`: `display` → type (`bar` → column, `row` → bar, `scalar` → card, `smartscalar` → kpi, `pivot` → matrix, text/heading → text); a metric card or `["metric", id]` → `{metric}`, other aggregations → `{ir}`; breakout → dimensions; `order-by`/`limit` → sort/`top_n`; native cards keep only layout (`native_visual` note). Layout is the 24-column grid. Parameters → slicers when wired to a known field (`parameter_unmapped` otherwise) |
| `view_count` | `usage.views` | All-time count; no period |
| Official collection, or a `verified` moderation review | `certification: certified` | Pro/Enterprise features; absent on OSS |

### IDs and order
- IDs come from `slugify(name)`, allocated in sorted order so the same instance always gets the same IDs: data sources by name; tables by schema, then name (model cards after tables, in the same namespace); fields by name within their dataset; metrics, segments and questions by name. Ties break by Metabase ID.
- `origin.key` is `<kind>:<Metabase ID>` (`database:1`, `table:2`, `field:13`, `card:12`, `segment:1`, `measure:7`, `glossary:3`); model-card columns use `column:<name>`. `normalizePresentation` resolves dashcard references through these keys. `entity_id` would be stable across instances, but not every object has one in the API.
- One source can hold several databases. The model's name and description come from the database when there's exactly one; otherwise the name is `Metabase`.

### MBQL → IR (`mbql.ts`)
Best effort over legacy MBQL (4). Anything not listed becomes `opaque` (whole metric) or an opaque node (part of it), with a `mb.mbql_unmapped` coverage entry.
- **Aggregations:** `count` (no argument) → `count_rows`; `count`, `sum`, `avg`, `min`, `max`, `median` → the same; `distinct` → `count_distinct`; `percentile` → `percentile` with `p`. `count-where`, `sum-where` → an aggregate with a `filter`; `share` → `count-where` / `count`. `aggregation-options` is unwrapped. `metric` → a metric reference. `stddev`, `var` and the cumulative aggregations stay opaque until we confirm which population/sample form Metabase compiles to.
- **Arithmetic** between aggregations or numbers: `+`, `-`, `*`, `/` (division by zero gives null, as Metabase compiles it).
- **Filters:** `=` (several values → `in`), `!=`, `<`, `>`, `<=`, `>=`, `between`, `is-null`, `not-null`, `contains`, `starts-with`, `ends-with` (with `case-sensitive`), `and`, `or`, `not`, and `segment` (inlined from the segment's predicate). `time-interval` → `relative_period`, desugared as Metabase does: `n < 0` covers `n…-1` (`n…0` with `include-current`), `n > 0` covers `1…n` (`0…n`), and `current`/`last`/`next` are `0`/`-1`/`1`; `minute` and `hour` units stay opaque. A comparison with `["relative-datetime", n, unit]` buckets the field to `unit` (Metabase's auto-bucketing), so `>= n` → `start: n`, `> n` → `start: n+1`, `<`/`<=` → `end`, `=` → `n…n`, `between` → both; `"current"` takes the field's `temporal-unit`; a field bucketed to another unit stays opaque. `relative-time-interval` (`n unit`, shifted by `offset unit`) → the `time-interval` range plus the offset, only when both units match. These follow Metabase's `desugar` source; check them on a real instance.
- **A query filter** applies to every aggregate in the metric; on a metric reference it becomes `in_context{set_filter, intersect}`.
- **Field references:** `["field", <id>, opts]` resolves through the field ID map; an implicit join (`source-field`) needs no extra IR, because the relationship is in the model. `["field", "<name>", opts]` resolves by column name when the source is a model card (`card__<id>`).
- The compiled SQL is always kept, so an opaque metric still has an exact query.

### Coverage codes (prefix `mb`)
`sensitive_field` and `hidden_table` (skipped), `mbql_unmapped` (unmapped), `native_metric` (note: kept as its query, no IR), `mbql5` (unmapped: no legacy MBQL could be fetched or read), `questions_skipped` (note: questions that use no metric), `no_data_studio` (note: before 0.59), `native_visual` (note), `parameter_unmapped` (unmapped), `compile_failed` (partial), `values_capped` (note: more than 20 distinct values), `later_stages` (partial: a dashboard card's later query stages aren't mapped), plus the kit's HTTP entries.

### Saved samples
- `fixtures/metabase/sample-database/` holds `responses.json` and trimmed response bodies for Metabase's Sample Database. The test runs `extract` on them offline (`fixtureContext`), checks `normalize` with `checkNormalize`, and compares the model with `metabaseSampleModel()`.
- **It is hand-written** to the API shapes in the research doc, and stays: it is the canonical model the context-builder, benchmark and exporter tests compare against.
- **Real captures** go in their own folders: `bun scripts/capture-metabase.ts [--config s2ac.config.yaml] [--source <id>] [--keep-values] <out-dir>` reads the Metabase source from the config (its API key from the env var the config names, e.g. a git-ignored `.env`), records every request `extract` and `extractPresentation` make, trims each response with the driver's own trim functions, swaps the host for `https://metabase.test`, scrubs `host` and field values, and writes the folder.
- `fixtures/metabase/docker-sample/` is a real capture from Metabase `v0.65.3.4` in Docker, made by `scripts/metabase-docker-sample.ts` (setup with a random unsaved password, an in-memory API key, our sample content, then the capture). `docker-sample.test.ts` replays it against a golden (`normalized.golden.json`).
- **What the real 0.65 capture taught us:** card lists, segments and measures come back as MBQL 5 (segments and measures have no legacy form, so `legacyFromMbql5` reads them); several values are `in`/`not-in`; `order-by` names an aggregation by its `lib/uuid`; dashboard cards can have several stages (we keep the first, which holds the measures and dimensions, and report `later_stages`); 0.65 refuses native SQL metric cards and filters inside a measure's definition; a suspended Metabase Cloud instance answers 200 with an HTML page, which `fetchJson` now reports by its title.

### Domains
One source with several databases sets `domain = <database name>` on its datasets (tables and model cards), metrics and measures (decided 2026-11-07, [context-builder.md §4](./context-builder.md#4-domains)), so each database gets its own domain file. A source with one database stays one domain. Collections are not used for domains.

### Not in v0
OSI `ai_context` and Pro/Enterprise serialization input.
