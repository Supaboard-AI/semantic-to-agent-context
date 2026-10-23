# Metabase: semantic-model extraction

Researched 2026-10-13. The [releases page](https://www.metabase.com/releases) lists **Metabase 63 (Jul 2026)** as the latest release, and the [MCP docs](https://www.metabase.com/docs/latest/ai/mcp) already mention **0.64**. Endpoint claims marked *(source)* were read directly from `metabase/metabase@master` source on this date. Master can contain unreleased code, so check each against the customer's version.

## TL;DR for the connector

- **Primary path: REST API with an API key.** It works on OSS and paid plans. Pull `/api/database/:id/metadata` (tables, fields, FKs, segments, legacy metrics hydrated) for the physical layer and `/api/card?f=all` filtered by `type ∈ {model, metric}` for the curated layer. Then add `/api/measure`, `/api/segment`, `/api/glossary` and `/api/collection/:id/items`.
- **Secondary path: serialization YAML / Remote Sync git repo.** This path is for Pro/Enterprise only. It yields cleaner, ID-free, diffable files, but OSS customers cannot use it.
- **Do not parse MBQL as a stable contract.** Since 0.57, cards serialize MBQL 5, and Metabase says to treat MBQL as opaque ([API changelog](https://www.metabase.com/docs/latest/developers-guide/api-changelog)). For the context builder, render a best-effort summary (source table, aggregation, filters, breakouts) and keep native SQL verbatim.
- Since 0.59 (Mar 2026), Metabase has an **explicit semantic layer**: the "Library" in Data Studio holds published tables with their segments and measures, official metrics, SQL snippets and a glossary ([Library docs](https://www.metabase.com/docs/latest/data-modeling/semantic-layer/library), [Metabase 59](https://www.metabase.com/releases/metabase-59)). Library content is the highest-signal input for agent context, so extract it first.

## Object model (what maps to our normalizer)

| Metabase object | Meaning | Normalizer target |
|---|---|---|
| Database → Table → Field | Synced physical schema plus admin-curated metadata: display name, description, semantic type, visibility, FK target | `entity` / `column` |
| Field `semantic_type` | Meaning tag such as `type/PK`, `type/FK`, `type/Currency` (list below) | column role / format hint |
| Field `fk_target_field_id` | FK edge declared in the Metabase data model, which may not exist in the warehouse | `relationship` |
| Card `type: "question"` | Saved query. Usually not semantic. Optionally harvest as "example queries" | examples (low priority) |
| Card `type: "model"` | Curated derived table (MBQL or SQL), with its own column metadata in `result_metadata` | `entity` (derived) |
| Card `type: "metric"` | Official aggregation plus default time dimension (new metrics, 0.50/0.51+) | `measure` / `metric` |
| Segment | Saved, named filter on a table | `filter` / `segment` |
| Measure | Saved aggregation on a table (Data Studio, 0.59+) | `measure` |
| Glossary term | Business term definition (0.59+) | `glossary` |
| Native query snippet | Reusable SQL fragment | `sql_snippet` |
| Collection | Folder tree. Indicates "official" or verified content | grouping / trust signal |
| OSI `ai_context` | Per-entity agent instructions (master source, see below) | `ai_notes` |

### Models, questions and metrics

- In 0.49, the `dataset: true` flag was replaced by `type: "model" | "question"` on `/api/card` ([changelog 0.49](https://www.metabase.com/docs/latest/developers-guide/api-changelog)).
- In 0.50, `/api/metric` was renamed to `/api/legacy-metric`, and **new metrics are cards** (`type: "metric"`) on `/api/card`. In 0.51, `/api/legacy-metric` was removed ([changelog](https://www.metabase.com/docs/latest/developers-guide/api-changelog)). Per the [legacy metrics page](https://metabase.com/docs/latest/data-modeling/legacy-metrics), users perceive the upgraded metrics as shipping in "version 51", and legacy metrics were auto-migrated.
- Master has a dedicated **`/api/metric`** namespace again. It is not the legacy one. It is a metrics API with `GET /`, `GET /:id` (returns `MetricWithDimensions`), `/:id/dimension*` management, `POST /dataset` and `POST /breakout-values` *(source: `src/metabase/metrics/api.clj`)*. Prefer `GET /api/metric/:id` when it exists, because it returns metric dimensions. Fall back to `/api/card` filtered by `type=metric`.
- **Measures** (`/api/measure`: `GET /`, `GET /:id`, `POST`, `PUT`, plus dimension values/search/remapping) take a `name`, a `description` and an MBQL `definition` whose source table is the owning table *(source: `src/metabase/measures/api.clj`)*. The [v59 notes](https://www.metabase.com/releases/metabase-59) say measures appear in Summarize.
- **Segments** (`/api/segment`: `GET /`, `GET /:id`, CRUD, `/:id/related`) *(source: `src/metabase/segments/rest/api.clj`)*. The [Data Studio docs](https://www.metabase.com/docs/latest/data-modeling/data-studio) describe segments as saved filters and measures as saved aggregations.

### Native SQL vs MBQL

- `dataset_query.type` is `"native"` (SQL in `native.query`, plus `template-tags`) or `"query"` (MBQL). Native models and metrics carry **no structured lineage**. Their column semantics live only in the card's `result_metadata`, so we have to use that. For native SQL, emit the SQL into context with the column docs.
- MBQL 5 has been the default serialization since 0.57. `GET /api/card/:id?legacy-mbql=true` returns MBQL 4 ([changelog 0.57](https://www.metabase.com/docs/latest/developers-guide/api-changelog)). Pin one form in the connector (recommend `legacy-mbql=true` while it exists, because more tooling understands it). Treat the result as opaque, with best-effort decoding.

## REST endpoints to use

All endpoints sit under `https://<host>/api`. The instance serves OpenAPI docs at `/api/docs` *(source: routes.clj, `"/docs"` route)*.

| Endpoint | Returns | Notes |
|---|---|---|
| `GET /api/database` | DB list | |
| `GET /api/database/:id/metadata` | DB plus all tables plus fields (with `target` FK field hydrated) plus segments plus metrics | Params: `include_hidden`, `include_editable_data_model`, `remove_inactive`, `skip_fields`. Users with "block" data perms get only names *(source: `warehouses_rest/api.clj`)*. This is the bulk call: one request per DB |
| `GET /api/table/:id/query_metadata` | One table with its fields, FKs and dimension options | Params: `include_hidden_fields`, `include_sensitive_fields`, `include_editable_data_model` (all default false) *(source: `warehouse_schema_rest/api/table.clj`)* |
| `GET /api/table/:id/fks` | Incoming FK edges (`origin`, `destination`, `relationship`) | Use for reverse relationships |
| `GET /api/table/card__:id/query_metadata` | Model or metric exposed as a virtual table | Good for model column metadata |
| `GET /api/field/:id`, `GET /api/field/:id/values` | Single field; distinct values (when `has_field_values = list`) | Values make good low-cardinality enums for context, but cap them |
| `GET /api/card?f=all` | All cards the caller can see | Filter client-side on `type`. Also `f=archived`, `f=mine`, etc. |
| `GET /api/card/:id` (`?legacy-mbql=true`) | Full card with `dataset_query` and `result_metadata` | |
| `GET /api/card/:id/query_metadata` (0.51+) | Combined DB, table and field metadata for a card | [changelog 0.51](https://www.metabase.com/docs/latest/developers-guide/api-changelog) |
| `GET /api/metric`, `GET /api/metric/:id` | New metrics API with dimensions | Master source; version unverified |
| `GET /api/measure`, `GET /api/segment` | Table-level aggregations and filters | |
| `GET /api/glossary` | Business terms | Master source (`glossary/api.clj`); Library glossary is 0.59+ |
| `GET /api/native-query-snippet` | SQL snippets | |
| `GET /api/collection/tree`, `GET /api/collection/:id/items?models=dataset&models=metric&models=card` | Folder structure; `authority_level` ("official") flags | The `models=` values are from training knowledge (*unverified* this session) |
| `GET /api/search?models=metric&models=dataset` | Cross-cut discovery | |
| `GET /api/osi/ai-context`, `GET /api/osi/ai-context/:entity-type/:id` | OSI `ai_context` blobs attached to table/model/metric/measure/segment | **Superuser only.** Master source only (`osi/ai_context/api.clj`). This is Metabase adopting the [Open Semantic Interchange](https://ossie.apache.org/) (now Apache Ossie) `ai_context` field. Release version **unverified** |
| `POST /api/ee/serialization/export` | tar.gz of YAML | Pro/EE. Synchronous ([serialization docs](https://www.metabase.com/docs/latest/installation-and-operation/serialization)) |

Master also has an `/api/agent/v1/*` surface (`search`, `construct-query`, `read-resource`, `execute`, question/metric/dashboard create) *(source: `agent_api/api.clj`)*. It targets AI agents rather than metadata export. *Unverified* which release exposes it.

### Semantic types

`semantic_type` values (each also takes the `type/` prefix) *(source: `src/metabase/types/core.cljc`)*: `PK`, `FK`, `Category`, `Enum`, `Name`/`Title` (*from training knowledge*), `Description`, `Comment`, `Quantity`, `Score`, `Share`, `Percentage`, `Currency`, `Duration`, `Location` (with children such as City, State, Country, ZipCode, Latitude, Longitude), `URL`, `Email`, `ImageURL`, `AvatarURL` (*training*), `IPAddress`, `Birthdate`, `CreationTemporal`, `JoinTemporal`, `UpdatedTemporal`, `CancelationTemporal`, `DeletionTemporal`, `Structured` (JSON/XML), `User`, `Source`/`Product`/`Company` (*training*).
Also keep `base_type` / `effective_type` (physical type, e.g. `type/Integer`, `type/DateTime`) and `coercion_strategy` (e.g. UNIX timestamp → datetime). The context builder should translate these into short hints (e.g. `amount (currency)`, `user_id → users.id`).

### Raw shape example (abridged, illustrative)

The keys below come from training knowledge of the `query_metadata` response and are consistent with the source read this session. Values are invented.

```json
{
  "id": 42, "db_id": 2, "schema": "public", "name": "orders",
  "display_name": "Orders", "description": "One row per checkout.",
  "entity_type": "entity/TransactionTable", "visibility_type": null,
  "fields": [
    { "id": 501, "name": "id", "display_name": "ID", "description": null,
      "base_type": "type/BigInteger", "effective_type": "type/BigInteger",
      "semantic_type": "type/PK", "fk_target_field_id": null,
      "visibility_type": "normal", "has_field_values": "none" },
    { "id": 502, "name": "user_id", "display_name": "User ID",
      "base_type": "type/Integer", "semantic_type": "type/FK",
      "fk_target_field_id": 610,
      "target": { "id": 610, "table_id": 7, "name": "id" } },
    { "id": 503, "name": "total", "display_name": "Total",
      "description": "Order total incl. tax, USD.",
      "base_type": "type/Float", "semantic_type": "type/Currency",
      "settings": { "currency": "USD" } },
    { "id": 504, "name": "status", "base_type": "type/Text",
      "semantic_type": "type/Category", "has_field_values": "list" }
  ],
  "segments": [ { "id": 3, "name": "Completed orders",
                  "description": "status = 'complete'", "definition": { "...": "MBQL" } } ],
  "db": { "id": 2, "engine": "postgres", "name": "Warehouse" }
}
```

A metric card from `GET /api/card/:id` (abridged, illustrative):

```json
{ "id": 88, "type": "metric", "name": "Revenue", "description": "Sum of completed order totals.",
  "collection_id": 12, "archived": false, "entity_id": "Xy7…",
  "dataset_query": { "database": 2, "type": "query",
    "query": { "source-table": 42, "aggregation": [["sum", ["field", 503, null]]],
               "filter": ["segment", 3] } },
  "result_metadata": [ { "name": "sum", "display_name": "Revenue",
                         "base_type": "type/Float", "semantic_type": "type/Currency" } ] }
```

For **models**, the curated column docs (descriptions, semantic types, FK mappings that users edit in "Edit metadata") live in `result_metadata[]` on the card. Treat that array as the column list of the model entity (*per training knowledge; consistent with the `card__:id/query_metadata` route*).

## Serialization / Remote Sync (Pro & Enterprise)

- **Serialization** exports YAML for collections, cards, dashboards, segments, snippets, settings and **the data model** (tables and fields with descriptions and semantic types). It is driven by the CLI (`export`/`import`) or by `POST /api/ee/serialization/export|import`. Options cover collection selection, skipping settings or the data model, and including field values or DB secrets. It is **Pro/Enterprise only** (self-hosted and Cloud), and export and import should use the same Metabase version ([serialization docs](https://www.metabase.com/docs/latest/installation-and-operation/serialization)).
- The YAML format is specified as the **Metabase Representation Format** (`metabase/representations` repo, with JSON schemas plus an npm validator) ([agent-driven development docs](https://www.metabase.com/docs/latest/ai/agent-driven-development)). In the YAML, numeric IDs become natural-key tuples (e.g. `fk_target_field_id: [db, schema, table, field]`) ([third-party skill summary](https://skillselion.com/skills/metabase/agent-skills/metabase-database-metadata), *not official*). That makes it a better input than the API for stable IDs across environments.
- **Remote Sync** pushes YAML to a git repo: top-level collections, Library content (published tables with segments and measures), snippets and transforms. **Table metadata does not sync**, so use serialization for that ([Remote Sync docs](https://metabase.com/docs/latest/installation-and-operation/remote-sync)). If a customer already has a Remote Sync repo, we can read it like a LookML repo, without any API access.
- **Decision:** build the connector on the REST API, because it covers OSS and all plans. Add an optional "serialized YAML / git" input adapter later.

## Auth

- **API keys** (since v49): `x-api-key: <key>` header. A key belongs to a **group** and inherits that group's permissions ([API keys docs](https://metabase.com/docs/latest/people-and-groups/api-keys)). Admins create them under Admin → Authentication → API keys. The docs do not flag API keys as paid-only, and OSS availability rests on community reports. Treat it as **likely OSS, not explicitly confirmed**. Recommend a dedicated "Context Extractor" group with data-model read on all DBs. Hidden and sensitive fields need explicit params and admin-level perms.
- **Session:** `POST /api/session` with `{username, password}` returns `{id}`, which the client sends as the `X-Metabase-Session` header (*training knowledge; `/session` route confirmed in routes.clj*). This breaks with SSO-only users, so prefer API keys.
- **MCP:** OAuth 2.0 through Metabase's embedded OAuth server with dynamic client registration ([MCP docs](https://www.metabase.com/docs/latest/ai/mcp)).

## OSS vs Pro/Enterprise

| Capability | OSS | Pro/Enterprise |
|---|---|---|
| REST metadata, cards, models, metrics, segments | yes | yes |
| Data Studio (measures, glossary, Library browsing) | yes, with some features limited ([v59](https://www.metabase.com/releases/metabase-59)) | full |
| Publishing to Library | **no** ("only available on Pro and Enterprise", [Library](https://www.metabase.com/docs/latest/data-modeling/semantic-layer/library)) | yes |
| Serialization YAML / Remote Sync / agent-driven dev CLI | **no** | yes |
| Non-admin data-model permissions | no (admin only) | yes, with the advanced-permissions token *(source)* |
| MCP server | yes ("open-sourced AI tools, official MCP server" in [Metabase 60](https://www.metabase.com/releases)) | yes, plus MCP usage analytics |
| Metabot | BYO LLM key on self-hosted (Anthropic first; OpenAI, Bedrock and Azure added in 63) | Metabase AI service on Cloud |

## Metabot / MCP (competitive context)

- **Official MCP server** (since 60, Apr 2026) uses Streamable HTTP at `/api/metabase-mcp` (master also routes `/api/mcp`). Admin enables it in Admin → AI → MCP ([MCP docs](https://www.metabase.com/docs/latest/ai/mcp)). Tools include `search`, `browse_data`, `get_content`, `glossary`, `execute_query`, `execute_sql`, `metric_write`, `measure_write`, `segment_write`, `question_write` and `visualize_query`. Scopes are `agent:content:read`, `agent:query:run`, `agent:sql:run`, and so on ([MCP tools](https://www.metabase.com/docs/latest/ai/mcp-tools)).
- **Metabot** reads glossary terms when it interprets prompts ([glossary docs](https://www.metabase.com/docs/latest/data-modeling/semantic-layer/glossary)). Since 61 it supports system-prompt customization and per-group AI governance ([releases](https://www.metabase.com/releases)).
- **Implication:** Metabase is moving to serve agents itself (MCP, the agent API, OSI `ai_context`). Our value for Metabase customers is **portable, compact, cross-tool context** (Metabase alongside dbt, Looker, etc.), not live querying. We could also use the MCP `get_content`/`browse_data` tools as an extraction channel, but REST is more complete and deterministic.

## Extraction gotchas

- Hidden fields (`visibility_type: "sensitive"|"retired"|"details-only"`) are excluded by default. Keep sensitive fields out of agent context.
- Descriptions are often empty on synced tables. Fall back to display names, semantic types and FK graphs, and flag the gaps in a coverage report.
- Metabase auto-infers semantic types at sync. Admin-set and auto-inferred types are indistinguishable in the API (*unverified*), so treat inferred `Category`/`Name` tags as low confidence.
- The `entity_id` (NanoID) is stable across instances and serialization. Use it as our external ID rather than the numeric `id`.
- Data access is permission-scoped. A key without data perms on a DB gets names only *(source)*.
