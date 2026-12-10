# Semantic to Agent Context

Copies the business definitions out of your BI tool (Metabase, Power BI or Tableau) into a folder of plain-text files that AI assistants can read. Your tables, what their columns mean, how each metric is calculated, your glossary and your dashboards end up in one place, so an AI such as Supaboard's answers questions the same way your dashboards do.

It reads definitions, not your data, and changes nothing in your BI tool.

## Get the app

Download the file for your computer from the **[latest release](https://github.com/Supaboard-AI/semantic-to-agent-context/releases/latest)** (under *Assets*):

| Your computer | Download | Then |
|---|---|---|
| Mac with Apple silicon (M1 or newer) | the file ending in `_aarch64.dmg` | Open it and drag the app into Applications. |
| Mac with Intel | the file ending in `_x64.dmg` | Same as above. |
| Windows | the file ending in `_x64-setup.exe` | Run it and follow the installer. |
| Linux | the `.AppImage` (or `.deb` for Ubuntu/Debian, `.rpm` for Fedora) | Make the AppImage executable and run it, or install the package. |

Not sure which Mac you have? Apple menu → **About This Mac**: "Chip: Apple M…" means Apple silicon.

**The first time you open it**, your computer may warn you, because the app isn't yet registered with Apple or Microsoft:

- **Mac:** if it says the app "can't be opened", right-click (or Control-click) the app in Applications, choose **Open**, then **Open** again. You only do this once.
- **Windows:** if you see "Windows protected your PC", click **More info**, then **Run anyway**.

**Updates are automatic.** When a new version is out, the app downloads it in the background the next time you open it. A note appears at the bottom left; click **Restart to use it**, or just keep working and get it next time.

## How to use it

1. Open the app and click **+ Add a source**.
2. Pick your tool: **Metabase**, **Power BI** or **Tableau**.
3. Choose **From files** or **From the server** where both are offered, then follow the guide on the left of the form. It says exactly what to fill in and where to find it in your tool.
4. To combine several tools in one go, click **+ Add a source** again.
5. Click **Execute**. The app shows what it is doing in plain English. It usually takes under a minute.
6. When it says **Your context is ready**, click **Save .zip…** and choose where to save it.

If something goes wrong, the app says what to fix. Click **Back to settings**: everything you typed is still there.

## What you need for each tool

| Tool | Easiest route | What you need |
|---|---|---|
| **Metabase** | From the server | Your Metabase web address and an **API key** made by a Metabase admin (Admin settings → Settings → Authentication → API keys). |
| **Power BI** | From files | The report saved as a **Power BI project** (`.pbip`) from Power BI Desktop: *File → Save as → Power BI project files*. A `.pbix` file can't be read directly. |
| **Tableau** | From files | Your data sources (`.tdsx`) and workbooks (`.twbx`) downloaded from Tableau into one folder. |

Power BI and Tableau can also be read straight from the server (Power BI with an Azure app registration, Tableau with a personal access token); the in-app guide walks through it. Those two server routes haven't been tried against a real company account yet; if one fails, the files route works.

## What you get

The `.zip` holds a folder of text files. Hand the whole folder to your AI assistant or to the Supaboard team.

| File | What it is |
|---|---|
| `INDEX.md` | Start here: a map of everything in the folder. |
| `entities/` | One file per table: what it holds, its columns and how tables connect. |
| `metrics/` | One file per metric: what it means and exactly how it is calculated. |
| `glossary.md` | Your business terms and their definitions. |
| `manifest.json` | A record of the run, including anything that couldn't be fully translated. |

A message such as "6 items couldn't be fully translated" is normal. Some BI features have no exact equivalent; those items are listed in `manifest.json` instead of being guessed.

## Your data and privacy

- **Definitions, not data.** No data rows are read, apart from up to 20 example values for short list-type fields in Metabase (such as product categories), which help an AI understand the field.
- **Nothing is changed** in Metabase, Power BI or Tableau.
- **Your keys stay on your computer.** They are kept in memory only while the app is open, sent only to your own BI server, never saved and never written into the output.
- **Everything runs on your computer.** The only other connection the app makes is to GitHub, to check for updates.

## If something goes wrong

| The app says | What to do |
|---|---|
| "The server refused the credentials (error 401)" or "(error 403)" | The key or token is wrong, expired, or doesn't have enough access. Create a new one as the guide describes. |
| "Couldn't reach the server" | Check the address, and your internet or VPN connection. |
| "The server answered "not found"" | The address is wrong. Copy it again as the guide describes. |
| "No Tableau files were found in the selected folder" | Pick the folder that holds the `.tdsx` / `.twbx` files. |
| "Something went wrong: …" | Open **Technical details** under the messages and send that text to whoever supports you. |

## Status

Early, working version. Metabase has been tested against a real Metabase server; Power BI and Tableau have been tested with sample files. Looker is planned. Progress is tracked in [docs/task-manager.md](./docs/task-manager.md).

---

## For developers

The app is a front end for the `s2ac` command-line tool, which does the work. It turns a BI semantic layer into compact, deterministic context: business definitions, a structured metric IR with its [spec](./docs/reference/ir-spec.md), field bindings and any native queries the source already has. It can also hand that context to Supaboard as one markdown file and turn BI dashboards into prompts that Supaboard's AI builds.

**What it does not do:** connect to warehouses, run queries or write its own SQL. Agents generate queries at runtime from the metric IR and `ir-spec.md` ([ADR-5, ADR-8](./docs/architecture.md)).

### Requirements

- [Bun](https://bun.sh) 1.3.9 or later

### Command line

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
    url: https://metabase.example.com   # API input (https, or http for internal servers)
    credentials:
      api_key: { env: METABASE_API_KEY }   # credentials are only ever env var references
  - id: tableau
    platform: tableau
    url: https://tableau.example.com/#/site/sales
    api_version: "3.19"   # optional, Tableau only: the server's REST API version (asked for when left out)
    credentials:
      pat_name: { env: TABLEAU_PAT_NAME }
      pat_secret: { env: TABLEAU_PAT_SECRET }
```

Then run:

```sh
bun run s2ac build                 # or: bun run s2ac build --config path/to/config.yaml --out out/
bun run s2ac --help
```

Once published, the CLI will run with `bunx semantic-to-agent-context`.

### Desktop app

`desktop/` is the Tauri app described above. It runs the same `s2ac build`: the CLI is compiled into one binary (`bun build --compile`) and shipped as a Tauri sidecar. Credentials are passed to it only as environment variables, so they are never written to disk; the config it gets is a temporary file in a folder that is deleted on the next run. The benchmark is not part of the app.

Needs Rust (stable) on top of Bun.

```sh
bun run desktop                     # dev: compiles the engine, then `tauri dev`
bun --cwd desktop run build         # an unsigned installer for this machine
```

### Releasing

Bump `version` in `desktop/src-tauri/tauri.conf.json` (and `desktop/package.json`, `desktop/src-tauri/Cargo.toml`), commit, then push a matching tag:

```sh
git tag -a v0.1.2 -m v0.1.2 && git push origin v0.1.2
```

[`.github/workflows/release.yml`](./.github/workflows/release.yml) builds macOS (Apple silicon and Intel), Windows and Linux, uploads them to a draft release and publishes it once every build is in. Installed apps check `releases/latest/download/latest.json` at launch and update themselves. Updates are signed: the private key is the repo secret `TAURI_SIGNING_PRIVATE_KEY` (keep an offline copy; without it no installed app can be updated again), the public key is in `tauri.conf.json`. macOS builds are ad-hoc signed, not notarized.

Files: `desktop/ui` (`connectors.js` holds each connector's fields and guide; `humanize.js` turns engine lines into sentences) and `desktop/src-tauri/src/main.rs` (`run_build`, `cancel_build`, `save_zip`).

### Development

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

### Repository layout

| Path | Package | Owns |
|---|---|---|
| `core/` | `@s2ac/core` | Canonical schema (Ossie superset), metric IR, driver contracts, validation, shared passes |
| `platforms/shared/` | `@s2ac/platforms-shared` | Shared driver kit: HTTP helpers, credentials, saved-sample harness, coverage helpers |
| `platforms/power-bi/` | `@s2ac/power-bi` | Power BI driver and DAX parser |
| `platforms/metabase/` | `@s2ac/metabase` | Metabase driver |
| `platforms/tableau/` | `@s2ac/tableau` | Tableau driver and calculation parser |
| `context-builder/` | `@s2ac/context-builder` | Markdown context, token budgets, `ir-spec.md`, `manifest.json` |
| `exporters/supaboard/` | `@s2ac/exporter-supaboard` | Supaboard hand-off (`supaboard-context.md`) and dashboard prompts |
| `cli/` | `semantic-to-agent-context` | The `s2ac` command: config loading and the build pipeline |
| `desktop/` | `@s2ac/desktop` | Tauri desktop app around the CLI (connector forms, plain-English progress, `.zip` output) |
| `fixtures/` | | Saved sample inputs for offline tests (see [fixtures/README.md](./fixtures/README.md)) |
| `docs/` | | Research, architecture decisions and plans (start with [docs/README.md](./docs/README.md)) |

## License

[Apache-2.0](./LICENSE). Sample models under `fixtures/` keep their own licenses; see [NOTICE](./NOTICE).
