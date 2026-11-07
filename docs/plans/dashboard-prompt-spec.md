# Plan: dashboard prompt spec

**Status:** spec 1.0 is built (2026-11-07). The trial run in Supaboard is still open. Tracks [task-manager.md item 9](../task-manager.md#9-dashboard-prompt-spec-plansdashboard-prompt-specmd).
**Package:** `@s2ac/exporter-supaboard` (`exporters/supaboard/src/dashboards.ts`, `renderDashboardPrompts`).
**Decisions:** ADR-11 (dashboards migrate as prompts that Supaboard's AI builds). The tools, grid and chart ids come from Supaboard backend `95c6cd87`, read-only:
- the dashboard tools: `src/centralised-ai/general_dashboard*.go`;
- the chart ids: `src/data_connector/dtos/chart_types.go`.

A BI dashboard can't be copied into Supaboard: a widget there is a live query plus a chart setting, and we never write queries (ADR-8). Instead, each BI report becomes a **prompt**. A person pastes it into the chat of a Supaboard agent that has the business context (`supaboard-context.md`). The agent's AI then writes each query from the metric definitions, runs it and builds the widgets.

## 1. Output

- **Path:** `dashboards/<source>/<report>.prompt.md`, one per BI report: a Metabase dashboard, or a Power BI or Tableau report.
- **Shape:** one Supaboard dashboard per report, with one page (tab) per BI page. Hidden pages are left out (decided 2026-11-07, since Supaboard dashboards have pages).
- **When:** written by `s2ac build` with `profile: supaboard`, only for sources whose driver extracts presentation.
- **Manifest:** listed with kind `dashboard_prompt`. `dashboard_prompt_spec` gives the version, and is present only when there are prompts.
- **Not knowledge:** prompts are not part of `supaboard-context.md`. They are instructions to run once.
- **Deterministic:** no LLM, and checked by the secret guard like every output file.

## 2. Sections

Every prompt has these sections, in this order:

1. **Header:**
   - an HTML comment with the spec version, platform, source ID and report origin;
   - `# Build the dashboard "<name>"`;
   - one line naming the source dashboard, the page count and the tab names, plus its description.
2. **How to build it:** fixed rules.
   - Look each metric up by ID in the context (`metrics/<source>/<id>.md`) and don't redefine it.
   - Write each query from the IR (`ir-spec.md`), run it with `query_data` (`query_mongo` for MongoDB), then `add_widget`.
   - Create the dashboard with `create_dashboard` and all its pages at once.
   - Lay widgets out with `set_layout`.
   - Create filters with `add_filter`.
3. **Pages:** for each page, `## Page n: <name>`, with:
   - **Page and report filters** in English.
   - **Filters to create:** one line per slicer, with its label, field, selection mode and default. On a page with MongoDB widgets, the line adds that it reaches them as a `$match` (Supaboard `3a545ff9`).
   - **Widgets in layout order** (top to bottom, then left to right), each `### n. <title>` with:
     - **Build with:** a chart id, table, KPI or text widget;
     - **Shows:** metrics as `` `id` "Name" ``, or an implicit aggregation in English;
     - **By:** dimensions;
     - **Only where:** visual filters;
     - **Sort;**
     - **Limit:** top N;
     - **Data: MongoDB** when the widget is Mongo-bound;
     - **Not carried over:** a `partial` or `unmapped` coverage message, if any;
     - **Position.**
4. **Manual steps:** widgets we can't describe, each with its page, title, original type and position. The AI tells the user about them and leaves their place free. Left out when empty.
   - images, links and embeds;
   - native-query cards;
   - text cards whose text wasn't captured.
5. **Done when:** a checklist:
   - the page count and names;
   - per widget, its chart family and metrics;
   - the widget count per page;
   - the filters exist and are wired;
   - "check with `get_dashboard` and `screenshot_dashboard`, then report what was built and what is left". Since there is no Supaboard connection, this self-check replaces the REST diff planned in ADR-11.

## 3. Chart vocabulary

| `VisualType` | Built as |
|---|---|
| `bar`, `column`, `line`, `area`, `combo`, `pie`, `donut`, `scatter`, `gauge`, `map`, `funnel`, `treemap`, `waterfall` | A chart with the same Supaboard chart id (`preferred_chart`). Supaboard's `bar` is horizontal and `column` vertical, the same as ours |
| `table` | Table widget |
| `matrix` | Table widget, pivoted |
| `card`, `kpi` | KPI widget |
| `text` | `add_text_widget` with the original markdown, or a manual step when the text wasn't captured |
| `other` with measures | A chart: the source type when Supaboard has that chart id (e.g. Metabase `sankey`), else "the Supaboard chart closest to the original `<type>`" |
| `image`, `other` without measures | Manual step |

A visual with no measures, dimensions, filters, sort or limit has nothing to build from, so it becomes a manual step too.

## 4. Layout

- Supaboard's grid is 48 columns, and rows are 30 px.
- **Scale:** 48 / grid width, where the grid width is `page.size.width`, or the widest `x + width` on the page when the size isn't known. Metabase sets 24 (its grid).
- x, y, w and h scale by the same factor and are rounded. w and h are at least 1, and x + w is clamped to 48.
- The prompt says positions are approximate.

## 5. Versioning

- `DASHBOARD_PROMPT_SPEC` is `1.0`.
- **Minor bump:** wording changes that don't change what gets built.
- **Major bump:** a section is added, removed or changes meaning, or a tool name changes.
- When Supaboard renames a dashboard tool or chart id, update `dashboards.ts` and bump.

## 6. Example

The real Metabase 0.65 capture's two dashboards, as golden files:
- [sales_overview.prompt.md](../../exporters/supaboard/test/docker-sample/dashboards/sample/sales_overview.prompt.md): two tabs, filters, a KPI, a column and bar chart, a table, and a native model card as a manual step.
- [e_commerce_insights.prompt.md](../../exporters/supaboard/test/docker-sample/dashboards/sample/e_commerce_insights.prompt.md): Metabase's own example dashboard, which also has multi-stage cards, a sankey, a boxplot and embeds.

The Docker capture predates text capture, so its text cards show as manual steps. The hand-written sample's text card renders as a text widget (`cli/src/commands/build.test.ts`).

## 7. Open

- **Trial run:** build 3–5 sample dashboards with Supaboard's AI, measure how faithful they are (widget count, metric, chart family), then tune the wording. This needs a Supaboard workspace, so the user runs it.
- **Visual-to-filter wiring:** slicers don't record which visuals they apply to, so the prompt says "every widget on the page that has the field".
- **Not kept:** link and embed URLs, image URLs, and native cards' SQL. They stay manual.
