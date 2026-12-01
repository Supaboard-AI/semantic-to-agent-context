# Fixtures

Saved inputs for offline tests. Drivers' `normalize` step is pure, so it is tested against these files without any network access.

## Layout

```
fixtures/<platform>/<sample>/
  SOURCE.md   required: origin URL, commit or capture date, license, and any changes made
  LICENSE     the upstream license, when it requires a copy
  model/      the input exactly as the driver reads it (PBIP folder, .tdsx, API responses, …)
```

- `<platform>` is a platform id from `@s2ac/core` (`power-bi`, `metabase`, `tableau`, `looker`).
- `<sample>` is lowercase with dashes.
- `fixtures/ci/` holds build configs for CI (the determinism check). It is not a platform.
- `tests/fixtures-convention.test.ts` enforces this layout.

## Rules

- Only add samples whose license allows redistribution, and record it in `SOURCE.md`.
- Never add credentials, tokens or personal data. Captured API responses must be scrubbed of hostnames, user names and e-mail addresses before they are committed.
- Fixtures are data. Never run scripts or notebooks that come with a sample.
- Don't edit a sample in place to make a test pass. If a change is needed, record it in `SOURCE.md`.

## Samples

| Platform | Sample | What it covers |
|---|---|---|
| power-bi | [sales-pbip](./power-bi/sales-pbip/SOURCE.md) | TMDL, 29 measures, calculation groups, field parameters, RLS roles, M expressions, `report.json` |
| power-bi | [bank-churn-directlake](./power-bi/bank-churn-directlake/SOURCE.md) | Direct Lake over OneLake, one table, 4 measures, report |
| tableau | [synthetic](./tableau/synthetic/SOURCE.md) | Hand-written `.tds`/`.twb` (and zipped `.tdsx`/`.twbx`): relationships, a physical join, custom SQL, LODs, table calcs, parameters, a user filter, a dashboard |

Still to collect: a redistributable Tableau Superstore (item 11). See [docs/task-manager.md](../docs/task-manager.md).
