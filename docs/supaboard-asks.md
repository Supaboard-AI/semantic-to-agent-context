# Asks for the Supaboard team

**Status:** closed, not filed (2026-11-07). There is no direct Supaboard connection any more (the hand-off is one markdown file, [plans/supaboard.md](./plans/supaboard.md)), so the loader asks (4, 7, 8) are moot and the rest weren't worth filing on their own. Kept for the record; drafted 2026-10-13, re-checked 2026-10-23.
**From:** the semantic-to-agent-context project, which loads BI semantic layers (Power BI, Metabase, Tableau, …) into Supaboard agents and migrates BI dashboards as prompts that Supaboard's AI builds. See [architecture.md](./architecture.md) ADR-9 to ADR-14.

- File paths refer to `development/backend` at commit `4173592b` (2026-10-23).
- Evidence is in [research/supaboard-integration.md](./research/supaboard-integration.md) and [research/open-questions.md](./research/open-questions.md).
- Each ask states what we do until it ships, so none of them blocks us.

| # | Ask | Priority | Size | Our workaround until it ships |
|---|---|---|---|---|
| 1 | Include `table_config` docs in `get_schemas` results | High | S | Also upload each table doc as a knowledge doc |
| 2 | Let `read_skill` show markdown/text reference files | Medium | S | Inline the IR spec into the skill body |
| 3 | Cap and rank verified queries in the general harness's pinned prompt | Medium | S | Cap verified queries in our own bundle (≤ 10, ranked by usage) |
| 4 | A bulk, versioned agent import with upsert and external IDs | High | M | Read, merge and write `PUT /agents/update/agent`, with title markers |
| 5 | ~~Let the AI create dashboard filter fields~~ | – | – | Not needed: the AI already has `add_filter` |
| 6 | ~~Make `query_mongo` results usable as live widgets~~ | – | – | Shipped in `3a545ff9` (2026-10-15) |
| 7 | An API version or capability endpoint | Medium | S | Pin a tested commit; check `/docs/doc.json` at startup |
| 8 | Scoped, namespace-bound API keys | Medium | M | Use a dedicated editor service account |
| 9 | Longer term: a first-class metric object | Low | L | Spread each metric across rules, knowledge docs and verified queries |

---

### 1. Include `table_config` docs in `get_schemas` results
- **Problem:** in the general harness, per-table markdown (`table_config.content`) never reaches the analyst automatically. `DBContext` carries only table names, and `get_schemas` returns columns but not the table doc. The doc is reachable only through the deferred tool `agent_get_table_config`. The best per-table context we migrate is therefore mostly unused.
- **Ask:** when `get_schemas` returns a table that has a `table_config` entry, include its `content` (truncated to a budget) in the result (`src/centralised-ai/general_queries.go:502-538`).

### 2. Let `read_skill` show markdown/text reference files
- **Problem:** `read_skill` returns the skill body and, for each reference file, only its URL. It extracts text only from PPTX and PDF (`src/search/tools_skill.go:54-59,94-110`). Markdown references are never shown to the model, which contradicts `docs/agent-skill-import.md:48`.
- **Ask:** inline `.md` and `.txt` references (with a size cap), or fix the doc.

### 3. Cap and rank verified queries in the general harness's pinned prompt
- **Problem:** the v3 runtime caps pinned verified queries at 10 (`src/centralised-ai/v3_runtime.go:145-152`); the general harness has no cap. A migrated model with many verified queries would inflate every prompt.
- **Ask:** apply the same cap in the general harness, ranked by usage or recency.

### 4. A bulk, versioned agent import with upsert and external IDs
- **Problem:**
  - `PUT /agents/update/agent` replaces `master_ruleset`, `table_config` and `verified_queries` wholesale (`src/agents/services.go`, around lines 348-355), so an importer must read, merge and write, and can overwrite a concurrent UI edit.
  - Verified queries, evals and rules have no ID or tag field, and skills aren't deduplicated by name (`src/agents/skills.go`), so re-imports can create duplicates.
  - There are no ETags.
- **Ask, in order of value:**
  1. An optional `external_id` (or `source`) on rules, verified queries, evals and skills, with upsert by `external_id`.
  2. `If-Match`/ETag on `PUT /agents/update/agent`.
  3. A `POST /agents/{ul}/import` endpoint that applies a whole bundle atomically, with a dry-run and an undo.

### 5. ~~Let the AI create dashboard filter fields~~ (not needed)
- The general harness already has an `add_filter` tool (`src/centralised-ai/general_dashboard_filters.go:404`, since 2026-09-16). One control can bind a column per source through `also_columns`.
- The draft relied on `docs/general-harness.md:28`, which still says filter creation is editor-only. Worth a one-line mention when filing, so that doc gets fixed.

### 6. ~~Make `query_mongo` results usable as live widgets~~ (shipped)
- Commit `3a545ff9` (2026-10-15) stores a `query_mongo` pipeline as Extended JSON for its provenance query (`mongoProvenanceQuery`, `src/centralised-ai/general_queries.go`), so `add_widget` accepts it.
- The same commit covers the follow-up: dashboard filters become a `$match` on Mongo widgets (`withMongoFilters`, `src/resource/snippet.go`), and Python widgets get filters through each `conn.run`.

### 7. An API version or capability endpoint
- **Problem:** routes have no version prefix or header. Swagger's `@version Beta 0.4` (`main.go:94`) hasn't changed since the first commit, and `/healthcheck` returns a hardcoded version. External tools can't tell which API they're talking to.
- **Ask:** return the build's git commit and a semantic API version from `/healthcheck` (or a new `/version`), and bump `@version` when request or response shapes change.

### 8. Scoped, namespace-bound API keys
- **Problem:** exchanging an API key creates a full session for the key's creator (`src/auth/api_keys.go:158-168`). It has no scopes and isn't bound to the key's namespace, and only admins and owners can create keys. An importer key therefore has admin rights, and session limits can make the exchange fail.
- **Ask:** keys with scopes (e.g. `agents:write`, `dashboards:read`) bound to one namespace, and exchanges exempt from the interactive session limit.

### 9. Longer term: a first-class metric object
- **Problem:** Supaboard has no semantic layer. A migrated metric is split across rules, a knowledge doc and verified queries.
- **Ask:** a metric object `{name, definition, ir, native_query per resource, owner, certified}` that agents can look up by name. Our metric IR and `ir-spec.md` could be its starting format.
