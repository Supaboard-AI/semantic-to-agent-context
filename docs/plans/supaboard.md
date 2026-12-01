# Plan: `supaboard`

**Status:** the hand-off is one markdown file, `supaboard-context.md` (2026-11-06). There is no direct Supaboard connection. Tracks [task-manager.md item 8](../task-manager.md#8-supaboard-planssupaboardmd).
**Package:** `@s2ac/exporter-supaboard` (`exporters/supaboard/src`). It depends only on `core` (architecture.md, package table).
**Decisions:** ADR-9 (superseded: one markdown file instead of a bundle and loader), ADR-13 (security report), ADR-14 (profile). Research: [supaboard-integration.md](../research/supaboard-integration.md).

The goal is a Supaboard agent that answers with our context. We don't call Supaboard's API: `s2ac build` writes the whole context as one markdown file, and that file is given to Supaboard as is.

## 1. `supaboard-context.md`

Written by `s2ac build` with `profile: supaboard`, next to the context tree (`markdown.ts`, `renderMarkdown`).
- **Order:** title and reading rules, then one part per kind: Overview (`INDEX.md`), Known gaps, Security, Domains, Glossary, Metrics, Tables, Worked examples, How to read the metric IR (`ir-spec.md`). Within a part, files are sorted by path.
- **Known gaps** (`gaps.ts`, `knownGaps`): per source, what the agent can't answer or where numbers may differ:
  - datasets with no warehouse table (`unbound` or `bi_only`, unless a query defines them);
  - data sources in Import or Extract mode;
  - metrics with neither IR nor a native query;
  - coverage entries of kind `blocker`, `unmapped`, `partial`, `permission` or `unsupported`.

  This is generated text marked `<!-- file: (generated) known gaps -->`, and the part is left out when there are no gaps.
- **Security** (`security.ts`, `securityReport`; ADR-13): per source with roles, since Supaboard has `denied_tables` / `denied_columns` and agent `access_users` but no row-level security:
  - the role names and model permissions (members are never in the model);
  - suggested `denied_tables` / `denied_columns` from object permissions with `access: "none"`, with the warehouse location when the binding knows it;
  - scope notes for fixed row filters (an agent of its own for the role's members, scoped to those rows);
  - a manual checklist for row filters with `dynamic: true` (`USERPRINCIPALNAME()`, `current_user`).

  Filters are shown as the source's text (DAX), or the IR predicate when there is none; e-mail addresses in them are masked. Marked `<!-- file: (generated) security -->`; left out when no source has roles (Metabase OSS has no RLS).
- **Shape:** each file starts with `<!-- file: <path> -->`, and its headings move down one level (outside code fences), so only the title and the part names are top-level. Links keep only their text. A file name in the text means the section marked with that name, as the preamble says.
- **Source of truth:** it reshapes the context builder's files, so it can't drift from the tree. The `supaboard` profile's per-file budgets (ADR-14) still apply to each part.
- **Size limits** (`limits.ts`): a Supaboard knowledge file holds at most 1,000,000 bytes of text and 500 chunks (backend `95c6cd87`: `src/agents/services.go` `maxKnowledgeText`; mem1 `ingest/pipeline.ts` `MAX_BYTES` and `MAX_CHUNKS`).
  - mem1 starts a chunk at every heading and packs text toward 512 tokens. `ingestChunks` is a port of its `sectionProse`, and it matched mem1's counts on 2026-11-07.
  - The chunk cap is the one that binds first: the 5-metric sample is 58 chunks and 21 KB.
- **Too big for one file** (decided 2026-11-07): the output becomes `supaboard-context/` instead, with:
  - one file per part (`overview.md`, `known-gaps.md`, `metrics.md`, …);
  - a part that is still too big packed into `metrics-1.md`, `metrics-2.md`, …;
  - an `INDEX.md` listing, for each file, the sections it holds.

  A single section over the limit stops the build. `s2ac build` removes whichever of the two forms an earlier build left, and logs each file's size and chunk count. Upload every file.
- **Deterministic** and checked by the secret guard like every output file.

Dashboards are handed over separately, as one prompt per BI report (`dashboards/<source>/<report>.prompt.md`); see [dashboard-prompt-spec.md](./dashboard-prompt-spec.md).

## 2. Tests

- Golden file for the Metabase sample: `exporters/supaboard/test/metabase-sample.context.md` (58 chunks).
- `gaps.test.ts`, `security.test.ts` (the Power BI synthetic fixture's OLS and `USERPRINCIPALNAME()` role, and `salesModel()`), `limits.test.ts` (chunk counts taken from mem1), and the topic-file split under tiny limits (`markdown.test.ts`).
- Every file of the tree appears exactly once, in reading order; only the title and part names are top-level headings; no links are left; headings inside code fences are untouched.
- `s2ac build` with the `supaboard` profile writes it (`cli/src/commands/build.test.ts`).

## 3. Open

- Revisit the Security part when Supaboard ships attribute-based row-level security (ADR-13): dynamic filters could then map to policies instead of a checklist.

## 4. Removed (2026-11-06)

Built on 2026-10-23 and tested only against a fake Supaboard, then deleted when the user chose the one-file hand-off:
- `supaboard-bundle.json`: the context routed into an agent's typed stores (overview, rules, table docs, pinned verified queries, knowledge, an IR skill, evals), with a blocker report.
- `bindings.yaml` (`output.bindings`): mapped our data sources to Supaboard resources.
- `s2ac load` and the `supaboard:` config section: applied the bundle through Supaboard's internal REST API, with ownership markers and idempotent re-imports.

If a direct connection comes back, start from [supaboard-integration.md](../research/supaboard-integration.md) and [supaboard-asks.md](../supaboard-asks.md); the store costs and API limits recorded there still hold.
