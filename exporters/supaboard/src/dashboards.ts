/**
 * Dashboard prompts (docs/plans/dashboard-prompt-spec.md, ADR-11): one prompt file per BI report,
 * which a person pastes into a Supaboard agent's chat so its AI builds the dashboard from the
 * context it already has. Deterministic text; we never write SQL or call Supaboard.
 *
 * Tool names, the 48-column grid and chart ids follow Supaboard backend `95c6cd87`
 * (`src/centralised-ai/general_dashboard*.go`, `src/data_connector/dtos/chart_types.go`).
 */
import {
  type CoverageEntry,
  describeMetricExpr,
  describePredicate,
  Names,
  type Page,
  PLATFORM_NAMES,
  parseFieldRef,
  type Report,
  type SemanticModel,
  type Visual,
  type VisualType,
} from "@s2ac/core";

/** Bump the minor version for wording changes, the major one when a section changes meaning. */
export const DASHBOARD_PROMPT_SPEC = "1.0";
export const GRID_COLUMNS = 48;

/** Supaboard's chart ids (`ChartTypes`, backend `src/data_connector/dtos/chart_types.go`). */
export const SUPABOARD_CHARTS: ReadonlySet<string> = new Set([
  "bar",
  "column",
  "pie",
  "donut",
  "stacked bar",
  "stacked column",
  "grouped bar",
  "grouped column",
  "grouped funnel",
  "grouped scatter",
  "stacked 100% bar",
  "stacked 100% column",
  "multiple line",
  "multiple area",
  "radar",
  "gauge",
  "area",
  "bubble",
  "scatter",
  "line",
  "funnel",
  "heatmap",
  "treemap",
  "sankey",
  "waterfall",
  "map",
  "combo",
  "sunburst",
  "calendar heatmap",
  "bump",
  "slope",
  "dumbbell",
  "beeswarm",
  "violin",
  "ridgeline",
  "network",
  "chord",
  "path tree",
]);

export const dashboardPromptPath = (model: string, report: string) =>
  `dashboards/${model}/${report}.prompt.md`;

/** How a visual is rebuilt: a chart (Supaboard chart id), a table, a KPI, text, or by hand. */
export type Build =
  | { kind: "chart"; chart: string }
  /** A chart type we don't model: the AI picks the closest Supaboard chart. */
  | { kind: "closest_chart"; original: string }
  | { kind: "table"; pivot: boolean }
  | { kind: "kpi" }
  | { kind: "text" }
  | { kind: "manual" };

export function buildFor(type: VisualType): Build {
  switch (type) {
    case "table":
      return { kind: "table", pivot: false };
    case "matrix":
      return { kind: "table", pivot: true };
    case "card":
    case "kpi":
      return { kind: "kpi" };
    case "text":
      return { kind: "text" };
    case "image":
    case "other":
      return { kind: "manual" };
    default:
      // The remaining visual types share Supaboard's chart id.
      return { kind: "chart", chart: type };
  }
}

export interface GridBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A visual's box on Supaboard's 48-column grid; rows scale like columns (both near 30 px). */
export function toGrid(layout: Visual["layout"], gridWidth: number): GridBox {
  const scale = GRID_COLUMNS / Math.max(1, gridWidth);
  const w = Math.min(GRID_COLUMNS, Math.max(1, Math.round(layout.width * scale)));
  const x = Math.min(GRID_COLUMNS - w, Math.max(0, Math.round(layout.x * scale)));
  return {
    x,
    y: Math.max(0, Math.round(layout.y * scale)),
    w,
    h: Math.max(1, Math.round(layout.height * scale)),
  };
}

/** The prompt files for one model's reports, by path; none when it has no presentation. */
export function renderDashboardPrompts(
  model: SemanticModel,
  entries: readonly CoverageEntry[] = [],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const report of model.presentation?.reports ?? []) {
    out.set(dashboardPromptPath(model.id, report.id), renderReport(model, report, entries));
  }
  return out;
}

const SLICER_MODE: Record<Page["slicers"][number]["mode"], string> = {
  single: "single value",
  multi: "multiple values",
  range: "range",
  relative_date: "relative date (e.g. last 30 days)",
  search: "text search",
  unknown: "pick the closest filter type",
};

function renderReport(
  model: SemanticModel,
  report: Report,
  entries: readonly CoverageEntry[],
): string {
  const names = new Names(model);
  const metricName = (id: string) => names.metric(id);
  const pages = [...report.pages].filter((p) => !p.hidden).sort((a, b) => a.ordinal - b.ordinal);
  const mongo = mongoDatasets(model);
  const manual: string[] = [];
  const done: string[] = [
    `- The dashboard "${report.name}" has ${pages.length} page(s), in this order: ${pages.map((p) => `"${p.name}"`).join(", ")}.`,
  ];

  const out = [
    `<!-- s2ac dashboard prompt, spec ${DASHBOARD_PROMPT_SPEC}; source ${model.platform} "${model.id}"${(report.origin?.key ?? report.origin?.path) ? `, ${report.origin?.key ?? report.origin?.path}` : ""} -->`,
    `# Build the dashboard "${report.name}"`,
    [
      `Rebuild the ${PLATFORM_NAMES[model.platform]} dashboard "${report.name}" as one Supaboard dashboard with ${pages.length} page(s) (tabs): ${pages.map((p) => `"${p.name}"`).join(", ")}.`,
      ...(report.description ? [`Its description: ${report.description}`] : []),
    ].join(" "),
    "## How to build it",
    [
      `- Use the metrics and tables in this agent's knowledge (the business context). Look each metric up by its ID: its section is \`metrics/${model.id}/<id>.md\`. Use the metric exactly as defined there; don't redefine it or invent one.`,
      "- For each widget, write the query from the metric's IR (see `ir-spec.md`) and the dimensions below, run it with `query_data` (`query_mongo` where the widget says MongoDB), then add it with `add_widget` using that result. Text widgets use `add_text_widget`.",
      "- Create the dashboard with `create_dashboard`, passing all pages at once. Then build each page in order.",
      `- Positions are on the ${GRID_COLUMNS}-column grid (rows are 30 px), scaled from the original layout, so they are approximate. Apply them with \`set_layout\` once a page's widgets exist.`,
      "- Create each listed filter with `add_filter` on its page and apply it to every widget on that page that has the field.",
    ].join("\n"),
  ];

  for (const [p, page] of pages.entries()) {
    const gridWidth =
      page.size?.width ?? Math.max(1, ...page.visuals.map((v) => v.layout.x + v.layout.width));
    const visuals = [...page.visuals].sort(
      (a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x,
    );
    const filters = [...report.filters, ...page.filters].map((f) => describePredicate(f, names));
    const pageMongo = visuals.some((v) => isMongo(v, model, mongo));
    out.push(`## Page ${p + 1}: ${page.name}`);
    const pageLines: string[] = [];
    if (filters.length > 0) {
      pageLines.push(`Every widget on this page is limited to: ${filters.join("; ")}.`);
    }
    if (page.slicers.length > 0) {
      pageLines.push(
        [
          "Filters to create with `add_filter`:",
          ...page.slicers.map(
            (s) =>
              `- "${s.title ?? s.id}" on ${names.field(s.field)}, ${SLICER_MODE[s.mode]}${s.default ? `, default: ${describePredicate(s.default, names)}` : ""}${pageMongo ? "; it reaches MongoDB widgets as a `$match`" : ""}`,
          ),
        ].join("\n"),
      );
    }
    if (pageLines.length > 0) out.push(pageLines.join("\n\n"));

    let built = 0;
    for (const v of visuals) {
      const title = v.title ?? (v.type === "text" ? "Text" : v.id);
      const box = toGrid(v.layout, gridWidth);
      const where = `x ${box.x}, y ${box.y}, w ${box.w}, h ${box.h}`;
      const known = buildFor(v.type);
      // An unmodelled chart whose data we kept (e.g. Metabase "sankey"): a chart, not a manual step.
      const build: Build =
        known.kind === "manual" && v.type === "other" && v.measures.length > 0
          ? SUPABOARD_CHARTS.has(v.source_type)
            ? { kind: "chart", chart: v.source_type }
            : { kind: "closest_chart", original: v.source_type }
          : known;
      const lost = entries.find(
        (e) =>
          e.object.type === "visual" &&
          e.object.name === `${report.name} / ${v.title ?? ""}` &&
          (e.kind === "partial" || e.kind === "unmapped"),
      );
      const unreadable =
        build.kind === "manual" ||
        (build.kind === "text"
          ? v.text === undefined
          : v.measures.length === 0 &&
            v.dimensions.length === 0 &&
            v.filters.length === 0 &&
            v.sort.length === 0 &&
            v.top_n === undefined);
      if (unreadable) {
        manual.push(
          `- Page "${page.name}", "${title}" (${v.source_type || v.type}, at ${where}): ${
            build.kind === "text"
              ? "a text block whose text wasn't kept; add it with `add_text_widget` from the original dashboard"
              : "its definition wasn't kept (e.g. a native query or an image); rebuild it from the original dashboard"
          }.`,
        );
        continue;
      }
      built++;
      const lines = [`### ${built}. ${title}`];
      if (build.kind === "text") {
        lines.push(`- Build with: \`add_text_widget\`, this text:\n\n${quote(v.text ?? "")}`);
        done.push(`- "${page.name}" / "${title}": a text block.`);
      } else {
        lines.push(`- Build with: ${buildText(build)}`);
        const shows = v.measures.map((m) =>
          "metric" in m
            ? `\`${m.metric}\` ${metricName(m.metric)}`
            : describeMetricExpr(m.ir, names),
        );
        lines.push(
          `- Shows: ${shows.length > 0 ? shows.join("; ") : "the rows themselves, not aggregated"}`,
        );
        if (v.dimensions.length > 0)
          lines.push(`- By: ${v.dimensions.map((d) => names.field(d)).join(", ")}`);
        if (v.filters.length > 0)
          lines.push(
            `- Only where: ${v.filters.map((f) => describePredicate(f, names)).join("; ")}`,
          );
        if (v.sort.length > 0)
          lines.push(
            `- Sort: ${v.sort
              .map(
                (s) =>
                  `${"metric" in s.by ? metricName(s.by.metric) : names.field(s.by.field)} ${s.direction === "asc" ? "ascending" : "descending"}`,
              )
              .join(", ")}`,
          );
        if (v.top_n)
          lines.push(
            `- Limit: the first ${v.top_n.n} rows${v.top_n.by ? ` by ${metricName(v.top_n.by.metric)}` : ""}`,
          );
        if (isMongo(v, model, mongo))
          lines.push("- Data: MongoDB; query it with `query_mongo`, then `add_widget`.");
        if (lost) lines.push(`- Not carried over: ${lost.message}. Ask the user how to handle it.`);
        done.push(
          `- "${page.name}" / "${title}": a ${doneFamily(build)}${shows.length > 0 ? ` showing ${shows.join("; ")}` : ""}.`,
        );
      }
      lines.push(`- Position: ${where}`);
      out.push(lines.join("\n"));
    }
    done.push(`- "${page.name}" has ${built} widget(s) built from this prompt.`);
  }

  if (manual.length > 0) {
    out.push(
      "## Manual steps",
      [
        "Tell the user these widgets need building by hand; leave their place free:",
        ...manual,
      ].join("\n"),
    );
  }
  done.push(
    "- Every filter listed above exists on its page and applies to the widgets with its field.",
    "- Check the result with `get_dashboard` and `screenshot_dashboard`, fix any difference from this list, then tell the user what was built and what is left for them.",
  );
  out.push("## Done when", done.join("\n"));
  return `${out.join("\n\n")}\n`;
}

function buildText(build: Build): string {
  switch (build.kind) {
    case "chart":
      return `a chart, \`preferred_chart\` "${build.chart}"`;
    case "table":
      return build.pivot
        ? "a table widget, pivoted (first dimension as rows, the rest as columns)"
        : "a table widget";
    case "kpi":
      return "a KPI widget";
    case "closest_chart":
      return `a chart; pick the Supaboard chart closest to the original "${build.original}"`;
    default:
      return build.kind;
  }
}

function doneFamily(build: Build): string {
  if (build.kind === "chart") return `chart "${build.chart}"`;
  if (build.kind === "closest_chart") return `chart close to "${build.original}"`;
  return build.kind === "kpi" ? "KPI" : "table";
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((l) => (l === "" ? ">" : `> ${l}`))
    .join("\n");
}

/** Datasets whose data source is MongoDB. */
function mongoDatasets(model: SemanticModel): Set<string> {
  const mongo = new Set(model.datasources.filter((d) => d.kind === "mongodb").map((d) => d.id));
  return new Set(
    model.datasets
      .filter((d) => d.binding.datasource !== undefined && mongo.has(d.binding.datasource))
      .map((d) => d.id),
  );
}

/** By the dataset of the visual's first metric, else of its first dimension. */
function isMongo(v: Visual, model: SemanticModel, mongo: Set<string>): boolean {
  const first = v.measures[0];
  const dataset =
    first !== undefined && "metric" in first
      ? model.metrics.find((m) => m.id === first.metric)?.dataset
      : v.dimensions[0] === undefined
        ? undefined
        : parseFieldRef(v.dimensions[0])?.dataset;
  return dataset !== undefined && mongo.has(dataset);
}
