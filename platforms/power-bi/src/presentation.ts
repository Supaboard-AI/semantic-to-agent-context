/**
 * Power BI reports → presentation (ADR-11; docs/plans/platforms.md §10). Both report formats,
 * PBIR-Legacy (`report.json` with JSON-in-strings) and PBIR (a `definition/` folder of JSON
 * files), are read into one internal shape first, then mapped against the normalized model by
 * table, column and measure name.
 */
import {
  type Aggregation,
  type Comparator,
  compareCodeUnits,
  type DriverContext,
  type FieldRef,
  fieldRef,
  type MetricExpr,
  type Page,
  type Predicate,
  type PresentationResult,
  type RawBundle,
  type Report,
  type SemanticModel,
  type Slicer,
  SlugAllocator,
  type SourceConfig,
  type ValueNode,
  type Visual,
  type VisualMeasure,
  type VisualType,
} from "@s2ac/core";
import { CoverageCollector } from "@s2ac/platforms-shared";
import { distinctCountWithBlank } from "./dax/to-ir.ts";
import { findModelFolder } from "./extract.ts";

export const FORMAT_REPORTS = "pbi-reports";

export interface PbiPresentationPayload {
  /** One entry per report: its files keyed by path relative to the `*.Report` folder. */
  reports: Array<{ name: string; files: Record<string, string> }>;
}

const VISUAL_TYPES: Record<string, VisualType> = {
  barChart: "bar",
  clusteredBarChart: "bar",
  hundredPercentStackedBarChart: "bar",
  columnChart: "column",
  clusteredColumnChart: "column",
  hundredPercentStackedColumnChart: "column",
  lineChart: "line",
  areaChart: "area",
  stackedAreaChart: "area",
  lineClusteredColumnComboChart: "combo",
  lineStackedColumnComboChart: "combo",
  pieChart: "pie",
  donutChart: "donut",
  scatterChart: "scatter",
  tableEx: "table",
  table: "table",
  pivotTable: "matrix",
  matrix: "matrix",
  card: "card",
  cardVisual: "card",
  multiRowCard: "card",
  kpi: "kpi",
  gauge: "gauge",
  map: "map",
  filledMap: "map",
  azureMap: "map",
  shapeMap: "map",
  funnel: "funnel",
  treemap: "treemap",
  waterfallChart: "waterfall",
  textbox: "text",
  image: "image",
};

const SLICERS = new Set(["slicer", "advancedSlicerVisual", "listSlicer", "textSlicer"]);
/** Shapes and buttons carry no data. */
const DECORATION = new Set([
  "shape",
  "basicShape",
  "actionButton",
  "pageNavigator",
  "bookmarkNavigator",
]);

/** Power BI `QueryAggregateFunction`. */
const AGGREGATIONS: Record<number, Aggregation> = {
  0: "sum",
  1: "avg",
  3: "min",
  4: "max",
  5: "count",
  6: "median",
};

const COMPARISONS: Record<number, Comparator> = { 0: "eq", 1: "gt", 2: "gte", 3: "lt", 4: "lte" };

// ── Extract ─────────────────────────────────────────────────────────────────────────────────

export async function extractPresentation(
  source: SourceConfig,
  ctx: DriverContext,
): Promise<RawBundle<PbiPresentationPayload>> {
  const coverage = new CoverageCollector("pbi");
  const reports: PbiPresentationPayload["reports"] = [];
  if (source.input.kind === "files") {
    const dir = source.input.path;
    const paths = await ctx.listFiles(dir);
    for (const folder of findModelFolder(paths, "Report")) {
      if (folder === "") continue;
      const files: Record<string, string> = {};
      for (const p of paths) {
        if (!p.startsWith(folder)) continue;
        const rel = p.slice(folder.length);
        if (rel === "report.json" || (rel.startsWith("definition/") && rel.endsWith(".json"))) {
          files[rel] = await ctx.readFile(`${dir}/${p}`);
        }
      }
      reports.push({
        name:
          folder
            .slice(0, -1)
            .split("/")
            .pop()
            ?.replace(/\.Report$/, "") ?? "",
        files,
      });
    }
  } else {
    coverage.note(
      "api_reports",
      { type: "source", name: source.id },
      "reports are read from PBIP folders; for API sources only the semantic model is read",
    );
  }
  return {
    platform: "power-bi",
    source: source.id,
    format: FORMAT_REPORTS,
    payload: { reports: reports.sort((a, b) => compareCodeUnits(a.name, b.name)) },
    gaps: coverage.entries(),
  };
}

// ── One shape for both formats ──────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;

interface RawField {
  kind: "column" | "measure" | "aggregation" | "level";
  entity: string;
  property: string;
  /** Aggregation function, or hierarchy name for a level. */
  fn?: number;
  hierarchy?: string;
}

interface RawVisual {
  name: string;
  visualType: string;
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  title?: string;
  fields: Array<{ role: string; field: RawField | undefined }>;
  sort: Array<{ field: RawField | undefined; direction: "asc" | "desc" }>;
  filters: Json[];
  objects: Json;
}

interface RawPage {
  name: string;
  ordinal: number;
  width?: number;
  height?: number;
  hidden: boolean;
  filters: Json[];
  visuals: RawVisual[];
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined || text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const obj = (v: unknown): Json =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** A query expression (`{Column: …}`, `{Measure: …}`, `{Aggregation: …}`, `{HierarchyLevel: …}`). */
function rawField(e: unknown, aliases: ReadonlyMap<string, string>): RawField | undefined {
  const x = obj(e);
  const entityOf = (inner: unknown): string | undefined => {
    const ref = obj(obj(obj(inner)["Expression"])["SourceRef"]);
    return str(ref["Entity"]) ?? aliases.get(str(ref["Source"]) ?? "");
  };
  for (const kind of ["Column", "Measure"] as const) {
    const c = x[kind];
    if (c !== undefined) {
      const entity = entityOf(c);
      const property = str(obj(c)["Property"]);
      if (entity === undefined || property === undefined) return undefined;
      return { kind: kind === "Column" ? "column" : "measure", entity, property };
    }
  }
  if (x["Aggregation"] !== undefined) {
    const a = obj(x["Aggregation"]);
    const inner = rawField(a["Expression"], aliases);
    return inner?.kind === "column"
      ? { ...inner, kind: "aggregation", fn: num(a["Function"]) }
      : undefined;
  }
  if (x["HierarchyLevel"] !== undefined) {
    const h = obj(x["HierarchyLevel"]);
    const hier = obj(obj(h["Expression"])["Hierarchy"]);
    const entity = entityOf(hier);
    const hierarchy = str(hier["Hierarchy"]);
    const level = str(h["Level"]);
    if (entity === undefined || hierarchy === undefined || level === undefined) return undefined;
    return { kind: "level", entity, property: level, hierarchy };
  }
  return undefined;
}

function aliasesOf(from: unknown): Map<string, string> {
  return new Map(
    arr(from).flatMap((f) => {
      const name = str(obj(f)["Name"]);
      const entity = str(obj(f)["Entity"]);
      return name !== undefined && entity !== undefined ? [[name, entity] as [string, string]] : [];
    }),
  );
}

function titleOf(containerObjects: unknown): string | undefined {
  const first = obj(arr(obj(containerObjects)["title"])[0]);
  const raw = obj(obj(obj(obj(first["properties"])["text"])["expr"])["Literal"])["Value"];
  const v = literalValue(str(raw));
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

/** `'text'` → text, `12L` → 12, `1.5D` → 1.5, `true`, `null`, `datetime'…'`. */
function literalValue(text: string | undefined): string | number | boolean | null | undefined {
  if (text === undefined) return undefined;
  const t = text.trim();
  if (t === "null") return null;
  if (t === "true" || t === "false") return t === "true";
  const quoted = /^'((?:[^']|'')*)'$/.exec(t);
  if (quoted) return (quoted[1] ?? "").replaceAll("''", "'");
  const dt = /^datetime'([^']*)'$/i.exec(t);
  if (dt) return dt[1] ?? "";
  const n = /^(-?\d+(?:\.\d+)?(?:E[+-]?\d+)?)[LDM]?$/i.exec(t);
  if (n) return Number(n[1]);
  return undefined;
}

function legacyPages(reportJson: Json): { pages: RawPage[]; filters: Json[] } {
  const sections = arr(reportJson["sections"]).map(obj);
  const pages = sections.map((s, index) => {
    const config = obj(parseJson(str(s["config"])));
    const visuals: RawVisual[] = arr(s["visualContainers"]).flatMap((vcRaw) => {
      const vc = obj(vcRaw);
      const config = obj(parseJson(str(vc["config"])));
      const sv = obj(config["singleVisual"]);
      const visualType = str(sv["visualType"]);
      if (visualType === undefined) return [];
      const query = obj(sv["prototypeQuery"]);
      const aliases = aliasesOf(query["From"]);
      // Projections give each Select item's role; Select gives the expression.
      const roleOf = new Map<string, string>();
      for (const [role, items] of Object.entries(obj(sv["projections"]))) {
        for (const item of arr(items)) {
          const ref = str(obj(item)["queryRef"]);
          if (ref !== undefined && !roleOf.has(ref)) roleOf.set(ref, role);
        }
      }
      const fields = arr(query["Select"]).map((sel) => ({
        role: roleOf.get(str(obj(sel)["Name"]) ?? "") ?? "Values",
        field: rawField(sel, aliases),
      }));
      const sort = arr(query["OrderBy"]).map((o) => ({
        field: rawField(obj(o)["Expression"], aliases),
        direction: num(obj(o)["Direction"]) === 2 ? ("desc" as const) : ("asc" as const),
      }));
      return [
        {
          name: str(config["name"]) ?? "",
          visualType,
          x: num(vc["x"]),
          y: num(vc["y"]),
          z: num(vc["z"]),
          width: num(vc["width"]),
          height: num(vc["height"]),
          ...(titleOf(sv["vcObjects"]) ? { title: titleOf(sv["vcObjects"]) as string } : {}),
          fields,
          sort,
          filters: arr(parseJson(str(vc["filters"]))).map(obj),
          objects: obj(sv["objects"]),
        },
      ];
    });
    return {
      name: str(s["displayName"]) ?? str(s["name"]) ?? `Page ${index + 1}`,
      ordinal: typeof s["ordinal"] === "number" ? s["ordinal"] : 0,
      width: num(s["width"]) || undefined,
      height: num(s["height"]) || undefined,
      hidden: config["visibility"] === 1,
      filters: arr(parseJson(str(s["filters"]))).map(obj),
      visuals,
    } as RawPage;
  });
  return { pages, filters: arr(parseJson(str(reportJson["filters"]))).map(obj) };
}

function pbirPages(files: Readonly<Record<string, string>>): { pages: RawPage[]; filters: Json[] } {
  const order = arr(obj(parseJson(files["definition/pages/pages.json"]))["pageOrder"]).flatMap(
    (n) => (typeof n === "string" ? [n] : []),
  );
  const pageDirs = [
    ...new Set(
      Object.keys(files).flatMap((p) => {
        const m = /^definition\/pages\/([^/]+)\/page\.json$/.exec(p);
        return m?.[1] === undefined ? [] : [m[1]];
      }),
    ),
  ].sort(compareCodeUnits);
  const pages = pageDirs.map((dir) => {
    const page = obj(parseJson(files[`definition/pages/${dir}/page.json`]));
    const visualFiles = Object.keys(files)
      .filter((p) =>
        new RegExp(`^definition/pages/${escapeRe(dir)}/visuals/[^/]+/visual\\.json$`).test(p),
      )
      .sort(compareCodeUnits);
    const visuals: RawVisual[] = visualFiles.flatMap((path) => {
      const v = obj(parseJson(files[path]));
      const visual = obj(v["visual"]);
      const visualType = str(visual["visualType"]);
      if (visualType === undefined) return [];
      const pos = obj(v["position"]);
      const query = obj(visual["query"]);
      const fields = Object.entries(obj(query["queryState"])).flatMap(([role, state]) =>
        arr(obj(state)["projections"]).map((p) => ({
          role,
          field: rawField(obj(p)["field"], new Map()),
        })),
      );
      const sort = arr(obj(query["sortDefinition"])["sort"]).map((s) => ({
        field: rawField(obj(s)["field"], new Map()),
        direction: str(obj(s)["direction"]) === "Descending" ? ("desc" as const) : ("asc" as const),
      }));
      const title = titleOf(visual["visualContainerObjects"]);
      return [
        {
          name: str(v["name"]) ?? path,
          visualType,
          x: num(pos["x"]),
          y: num(pos["y"]),
          z: num(pos["z"]),
          width: num(pos["width"]),
          height: num(pos["height"]),
          ...(title ? { title } : {}),
          fields,
          sort,
          filters: arr(obj(v["filterConfig"])["filters"]).map(obj),
          objects: obj(visual["objects"]),
        },
      ];
    });
    const index = order.indexOf(dir);
    return {
      name: str(page["displayName"]) ?? dir,
      ordinal: index === -1 ? order.length + pageDirs.indexOf(dir) : index,
      width: num(page["width"]) || undefined,
      height: num(page["height"]) || undefined,
      hidden: page["visibility"] === "HiddenInViewMode",
      filters: arr(obj(page["filterConfig"])["filters"]).map(obj),
      visuals,
    } as RawPage;
  });
  const report = obj(parseJson(files["definition/report.json"]));
  return { pages, filters: arr(obj(report["filterConfig"])["filters"]).map(obj) };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── Normalize ───────────────────────────────────────────────────────────────────────────────

interface Names {
  field(entity: string, column: string): FieldRef | undefined;
  level(entity: string, hierarchy: string, level: string): FieldRef | undefined;
  dataset(entity: string): string | undefined;
  metric(name: string): string | undefined;
}

function namesOf(model: SemanticModel): Names {
  const datasets = new Map(model.datasets.map((d) => [d.name.toLowerCase(), d]));
  const metrics = new Map(model.metrics.map((m) => [m.name.toLowerCase(), m.id]));
  return {
    field: (entity, column) => {
      const d = datasets.get(entity.toLowerCase());
      const f = d?.fields.find((x) => x.name.toLowerCase() === column.toLowerCase());
      return d && f ? fieldRef(d.id, f.id) : undefined;
    },
    level: (entity, hierarchy, level) => {
      const d = datasets.get(entity.toLowerCase());
      const h = d?.hierarchies.find((x) => x.name.toLowerCase() === hierarchy.toLowerCase());
      const l = h?.levels.find((x) => x.name.toLowerCase() === level.toLowerCase());
      return d && l ? fieldRef(d.id, l.field) : undefined;
    },
    dataset: (entity) => datasets.get(entity.toLowerCase())?.id,
    metric: (name) => metrics.get(name.toLowerCase()),
  };
}

export function normalizePresentation(
  raw: RawBundle<PbiPresentationPayload>,
  model: SemanticModel,
): PresentationResult {
  const coverage = new CoverageCollector("pbi");
  const names = namesOf(model);
  const reportIds = new SlugAllocator();
  const reports: Report[] = raw.payload.reports.map((r) => {
    const legacy = r.files["report.json"];
    const parsed = legacy !== undefined ? legacyPages(obj(parseJson(legacy))) : pbirPages(r.files);
    if (legacy === undefined && r.files["definition/report.json"] === undefined) {
      coverage.partial(
        "report_unreadable",
        { type: "report", name: r.name },
        "neither report.json nor a definition/ folder was found",
      );
    }
    const pageIds = new SlugAllocator();
    const pages: Page[] = parsed.pages
      .map((p, i) => ({ p, i }))
      .sort((a, b) => a.p.ordinal - b.p.ordinal || a.i - b.i)
      .map(({ p }, ordinal) => page(p, ordinal, pageIds.allocate(p.name), r.name, names, coverage));
    return {
      id: reportIds.allocate(r.name),
      name: r.name,
      filters: filters(parsed.filters, names, coverage, { type: "report", name: r.name }),
      pages,
      origin: { path: `${r.name}.Report` },
    };
  });
  return { presentation: { reports }, entries: coverage.entries() };
}

function page(
  p: RawPage,
  ordinal: number,
  id: string,
  report: string,
  names: Names,
  coverage: CoverageCollector,
): Page {
  const where = `${report} / ${p.name}`;
  const ordered = [...p.visuals].sort(
    (a, b) => a.y - b.y || a.x - b.x || a.z - b.z || compareCodeUnits(a.name, b.name),
  );
  const visualIds = new SlugAllocator();
  const slicerIds = new SlugAllocator();
  const visuals: Visual[] = [];
  const slicers: Slicer[] = [];
  for (const v of ordered) {
    const object = { type: "visual", name: `${where} / ${v.title ?? v.visualType}` };
    if (SLICERS.has(v.visualType)) {
      const s = slicer(v, names, coverage, object);
      if (s !== undefined) slicers.push({ ...s, id: slicerIds.allocate(v.title ?? s.id) });
      continue;
    }
    if (DECORATION.has(v.visualType)) continue;
    visuals.push(visual(v, visualIds, names, coverage, object));
  }
  const out: Page = {
    id,
    name: p.name,
    ordinal,
    filters: filters(p.filters, names, coverage, { type: "page", name: where }),
    slicers,
    visuals,
    hidden: p.hidden,
  };
  if (p.width !== undefined && p.height !== undefined)
    out.size = { width: p.width, height: p.height };
  return out;
}

function visual(
  v: RawVisual,
  ids: SlugAllocator,
  names: Names,
  coverage: CoverageCollector,
  object: { type: string; name: string },
): Visual {
  const type = VISUAL_TYPES[v.visualType] ?? "other";
  if (VISUAL_TYPES[v.visualType] === undefined) {
    coverage.note(
      "custom_visual",
      object,
      `visual type "${v.visualType}" has no equivalent; only its layout is kept`,
    );
  }
  const measures: VisualMeasure[] = [];
  const dimensions: FieldRef[] = [];
  for (const { field } of v.fields) {
    if (field === undefined) {
      coverage.note("unresolved_field", object, "a field of this visual could not be read");
      continue;
    }
    const resolved = resolve(field, names);
    if (resolved === undefined) {
      coverage.note(
        "unresolved_field",
        object,
        `${field.entity}[${field.property}] is not in the model`,
      );
    } else if ("metric" in resolved || "ir" in resolved) measures.push(resolved);
    else if (!dimensions.includes(resolved.field)) dimensions.push(resolved.field);
  }
  const sort: Visual["sort"] = [];
  for (const s of v.sort) {
    const resolved = s.field === undefined ? undefined : resolve(s.field, names);
    if (resolved !== undefined && "metric" in resolved)
      sort.push({ by: { metric: resolved.metric }, direction: s.direction });
    else if (resolved !== undefined && "field" in resolved)
      sort.push({ by: { field: resolved.field }, direction: s.direction });
  }
  const topN = v.filters.map((f) => topNOf(obj(f["filter"]), names)).find((t) => t !== undefined);
  const out: Visual = {
    id: ids.allocate(v.title ?? autoTitle(v)),
    type,
    source_type: v.visualType,
    measures,
    dimensions,
    filters: filters(v.filters, names, coverage, object),
    sort,
    layout: {
      x: Math.round(v.x),
      y: Math.round(v.y),
      width: Math.round(v.width),
      height: Math.round(v.height),
    },
    origin: { key: v.name },
  };
  if (v.title !== undefined) out.title = v.title;
  if (topN !== undefined) out.top_n = topN;
  if (type === "text") {
    const text = textOf(v.objects);
    if (text !== undefined) out.text = text;
  }
  return out;
}

/** Power BI's own title for an untitled visual: "Revenue and Quantity by Region". */
function autoTitle(v: RawVisual): string {
  const values = v.fields.filter(
    (f) => f.field && f.field.kind !== "column" && f.field.kind !== "level",
  );
  const groups = v.fields.filter((f) => f.field?.kind === "column" || f.field?.kind === "level");
  const names = (list: typeof v.fields) =>
    list
      .map((f) => f.field?.property ?? "")
      .slice(0, 2)
      .join(" and ");
  const title = [names(values), names(groups)].filter((x) => x !== "").join(" by ");
  return title === "" ? v.visualType : title;
}

type Resolved = { metric: string } | { ir: MetricExpr; label: string } | { field: FieldRef };

function resolve(f: RawField, names: Names): Resolved | undefined {
  if (f.kind === "measure") {
    const metric = names.metric(f.property);
    return metric === undefined ? undefined : { metric };
  }
  if (f.kind === "level") {
    const ref = names.level(f.entity, f.hierarchy ?? "", f.property);
    return ref === undefined ? undefined : { field: ref };
  }
  const ref = names.field(f.entity, f.property);
  const dataset = names.dataset(f.entity);
  if (ref === undefined || dataset === undefined) return undefined;
  if (f.kind === "column") return { field: ref };
  const label = `${f.entity}[${f.property}]`;
  if (f.fn === 2)
    return { ir: distinctCountWithBlank(dataset, ref), label: `Count (distinct) of ${label}` };
  const agg = AGGREGATIONS[f.fn ?? -1];
  if (agg === undefined) return undefined;
  return {
    ir: { op: "aggregate", agg, dataset, expr: { op: "field", field: ref } },
    label: `${agg} of ${label}`,
  };
}

function slicer(
  v: RawVisual,
  names: Names,
  coverage: CoverageCollector,
  object: { type: string; name: string },
): Slicer | undefined {
  const raw = v.fields.find((f) => f.field?.kind === "column" || f.field?.kind === "level")?.field;
  const resolved = raw === undefined ? undefined : resolve(raw, names);
  if (resolved === undefined || !("field" in resolved)) {
    coverage.note("unresolved_field", object, "the slicer's field is not in the model");
    return undefined;
  }
  const props = (key: string) => obj(obj(arr(v.objects[key])[0])["properties"]);
  const literal = (o: Json, key: string) =>
    literalValue(str(obj(obj(obj(o[key])["expr"])["Literal"])["Value"]));
  const mode = literal(props("data"), "mode");
  const single = literal(props("selection"), "singleSelect") === true;
  const out: Slicer = {
    id: v.title ?? resolved.field,
    field: resolved.field,
    mode:
      mode === "Between" || mode === "Before" || mode === "After"
        ? "range"
        : mode === "Relative"
          ? "relative_date"
          : single
            ? "single"
            : "multi",
  };
  if (v.title !== undefined) out.title = v.title;
  const saved = obj(obj(props("general")["filter"])["filter"]);
  if (Object.keys(saved).length > 0) {
    const p = where(saved, names);
    if (p !== undefined) out.default = p;
  }
  return out;
}

/** A Top N filter: `IN` a subquery with `Top` and an `OrderBy` measure. */
function topNOf(body: Json, names: Names): Visual["top_n"] | undefined {
  for (const from of arr(body["From"])) {
    const query = obj(obj(obj(obj(from)["Expression"])["Subquery"])["Query"]);
    const n = query["Top"];
    if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) continue;
    const order = rawField(obj(arr(query["OrderBy"])[0])["Expression"], aliasesOf(query["From"]));
    const by = order === undefined ? undefined : resolve(order, names);
    return by !== undefined && "metric" in by ? { n, by: { metric: by.metric } } : { n };
  }
  return undefined;
}

/** Filter-pane filters (`filters` / `filterConfig.filters`) → predicates. */
function filters(
  list: readonly Json[],
  names: Names,
  coverage: CoverageCollector,
  object: { type: string; name: string },
): Predicate[] {
  const out: Predicate[] = [];
  for (const f of list) {
    const body = obj(f["filter"]);
    if (Object.keys(body).length === 0 || topNOf(body, names) !== undefined) continue;
    const p = where(body, names);
    if (p === undefined) {
      const type = str(f["type"]);
      coverage.note(
        "filter_unmapped",
        object,
        type ? `a ${type} filter is not mapped` : "a filter is not mapped",
      );
      continue;
    }
    out.push(p);
  }
  return out;
}

/** `{From, Where: [{Condition}]}` → one predicate (ANDed). */
function where(body: Json, names: Names): Predicate | undefined {
  const aliases = aliasesOf(body["From"]);
  const parts = arr(body["Where"]).map((w) => condition(obj(obj(w)["Condition"]), aliases, names));
  if (parts.length === 0 || parts.some((p) => p === undefined)) return undefined;
  return parts.length === 1 ? parts[0] : { op: "and", args: parts as Predicate[] };
}

function condition(c: Json, aliases: Map<string, string>, names: Names): Predicate | undefined {
  const fieldOf = (e: unknown): FieldRef | undefined => {
    const f = rawField(e, aliases);
    if (f === undefined) return undefined;
    const r = resolve(f, names);
    return r !== undefined && "field" in r ? r.field : undefined;
  };
  const value = (e: unknown): ValueNode | undefined => {
    const lit = obj(obj(e)["Literal"])["Value"];
    const raw = str(lit);
    const v = literalValue(raw);
    if (v === undefined) return undefined;
    if (raw !== undefined && /^datetime'/i.test(raw)) {
      const text = String(v);
      const date = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?$/.exec(text);
      return date
        ? { op: "literal", value: date[1] ?? text, datatype: "date" }
        : { op: "literal", value: text, datatype: "datetime" };
    }
    return { op: "literal", value: v };
  };
  if (c["In"] !== undefined) {
    const inn = obj(c["In"]);
    const exprs = arr(inn["Expressions"]);
    if (exprs.length !== 1 || inn["Table"] !== undefined) return undefined;
    const field = fieldOf(exprs[0]);
    const values = arr(inn["Values"]).map((row) =>
      arr(row).length === 1 ? value(arr(row)[0]) : undefined,
    );
    if (field === undefined || values.some((v) => v === undefined)) return undefined;
    return { op: "in", field, values: values as ValueNode[] };
  }
  if (c["Not"] !== undefined) {
    const inner = condition(obj(obj(c["Not"])["Expression"]), aliases, names);
    return inner === undefined ? undefined : { op: "not", arg: inner };
  }
  if (c["And"] !== undefined || c["Or"] !== undefined) {
    const op = c["And"] !== undefined ? "and" : "or";
    const node = obj(c["And"] ?? c["Or"]);
    const l = condition(obj(node["Left"]), aliases, names);
    const r = condition(obj(node["Right"]), aliases, names);
    return l === undefined || r === undefined ? undefined : { op, args: [l, r] };
  }
  if (c["Comparison"] !== undefined) {
    const cmp = obj(c["Comparison"]);
    const kind = COMPARISONS[num(cmp["ComparisonKind"])];
    const field = fieldOf(cmp["Left"]);
    const v = value(cmp["Right"]);
    if (kind === undefined || field === undefined || v === undefined) return undefined;
    return { op: "compare", field, cmp: kind, value: v };
  }
  return undefined;
}

function textOf(objects: Json): string | undefined {
  const paragraphs = arr(obj(obj(arr(objects["general"])[0])["properties"])["paragraphs"]);
  const lines = paragraphs.map((p) =>
    arr(obj(p)["textRuns"])
      .map((r) => str(obj(r)["value"]) ?? "")
      .join(""),
  );
  const text = lines.join("\n").trim();
  return text === "" ? undefined : text;
}
