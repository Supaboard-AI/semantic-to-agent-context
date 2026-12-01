/**
 * Tableau workbooks → presentation (ADR-11, docs/plans/platforms.md §11): workbook → report,
 * dashboard → page, worksheet zone → visual, filter zone → slicer. Worksheets on no dashboard get
 * a page each.
 */
import {
  type Aggregation,
  compareCodeUnits,
  type DriverContext,
  type FieldRef,
  type Page,
  type Predicate,
  type PresentationResult,
  type RawBundle,
  type Report,
  type SemanticModel,
  type Slicer,
  SlugAllocator,
  type SourceConfig,
  type Visual,
  type VisualMeasure,
  type VisualType,
} from "@s2ac/core";
import { CoverageCollector } from "@s2ac/platforms-shared";
import { signIn, signOut } from "./api.ts";
import { unbracket } from "./datasource.ts";
import { readDocuments, siteDocuments } from "./extract.ts";
import { buildUnits, filterPredicate } from "./normalize.ts";
import { FORMAT_API, FORMAT_FILES, type TableauDocument } from "./payload.ts";
import { allText, childAt, childOf, childrenOf, descendants, type XmlElement } from "./xml.ts";

export interface TableauPresentationPayload {
  documents: TableauDocument[];
}

export async function extractPresentation(
  source: SourceConfig,
  ctx: DriverContext,
): Promise<RawBundle<TableauPresentationPayload>> {
  if (source.input.kind === "files") {
    return {
      platform: "tableau",
      source: source.id,
      format: FORMAT_FILES,
      payload: { documents: await readDocuments(source.input.path, ctx) },
      gaps: [],
    };
  }
  // ponytail: downloads the site a second time (extract and presentation are separate calls);
  // share one download if a large site makes this slow.
  const coverage = new CoverageCollector("tab");
  const session = await signIn(source, ctx, source.input.url);
  try {
    const documents = await siteDocuments(session, ctx, coverage);
    return {
      platform: "tableau",
      source: source.id,
      format: FORMAT_API,
      payload: { documents },
      gaps: coverage.entries(),
    };
  } finally {
    await signOut(session, ctx);
  }
}

const AGGREGATIONS: Record<string, Aggregation> = {
  sum: "sum",
  avg: "avg",
  min: "min",
  max: "max",
  cnt: "count",
  ctd: "count_distinct",
  med: "median",
  stdv: "stddev_samp",
  stdvp: "stddev_pop",
  var: "var_samp",
  varp: "var_pop",
};

/** Zone positions are on a 100 000 × 100 000 grid over the dashboard. */
const ZONE_UNITS = 100_000;
const SHEET_SIZE = { width: 1000, height: 600 };

type Token =
  | { kind: "measure"; measure: VisualMeasure }
  | { kind: "dimension"; field: FieldRef; time: boolean }
  | { kind: "generated" }
  | { kind: "unresolved"; text: string };

export function normalizePresentation(
  raw: RawBundle<TableauPresentationPayload>,
  model: SemanticModel,
): PresentationResult {
  const coverage = new CoverageCollector("tab");
  const { byReference, workbooks } = buildUnits(raw.payload);
  const fields = new Map<string, FieldRef>();
  const timeFields = new Set<FieldRef>();
  for (const ds of model.datasets) {
    for (const f of ds.fields) {
      if (f.origin?.key === undefined) continue;
      const ref: FieldRef = `${ds.id}.${f.id}`;
      fields.set(f.origin.key.toLowerCase(), ref);
      if (f.dimension?.is_time) timeFields.add(ref);
    }
  }
  const metrics = new Map(
    model.metrics.flatMap((m) =>
      m.origin?.key === undefined ? [] : [[m.origin.key.toLowerCase(), m.id] as const],
    ),
  );

  const reportIds = new SlugAllocator();
  const reports: Report[] = [];
  const docs = raw.payload.documents
    .filter((d) => d.kind === "twb")
    .sort((a, b) => compareCodeUnits(a.name, b.name));
  for (const doc of docs) {
    const root = workbooks.get(doc.path);
    if (root === undefined) continue;

    /** `[ds].[deriv:name:suffix]` → what it shows. */
    const token = (text: string): Token => {
      const m = /^\[((?:[^\]]|\]\])*)\]\.\[((?:[^\]]|\]\])*)\]$/.exec(text.trim());
      if (m === null) return { kind: "unresolved", text };
      const unit = byReference.get(`${doc.path}#${unbracket(`[${m[1]}]`)}`);
      const inner = unbracket(`[${m[2]}]`);
      if (/\(generated\)$|^:Measure (Names|Values)$/.test(inner)) return { kind: "generated" };
      if (unit === undefined) return { kind: "unresolved", text };
      const parts = /^([a-z]*):(.*):([a-z]+)$/.exec(inner);
      const deriv = parts?.[1] ?? "none";
      const name = parts?.[2] ?? inner;
      const key = (prefix: string) => `${prefix}:${unit.name}/${name}`.toLowerCase();
      const metric = metrics.get(key("calc"));
      if (metric !== undefined) return { kind: "measure", measure: { metric } };
      const field = fields.get(key("field")) ?? fields.get(key("calc"));
      if (field === undefined) return { kind: "unresolved", text };
      const agg = AGGREGATIONS[deriv];
      if (agg !== undefined) {
        return {
          kind: "measure",
          measure: {
            ir: {
              op: "aggregate",
              agg,
              dataset: field.split(".")[0] as string,
              expr: { op: "field", field },
            },
          },
        };
      }
      return { kind: "dimension", field, time: timeFields.has(field) || deriv !== "none" };
    };
    const shelf = (text: string | undefined): Token[] =>
      [...(text ?? "").matchAll(/\[(?:[^\]]|\]\])*\]\.\[(?:[^\]]|\]\])*\]/g)].map((m) =>
        token(m[0]),
      );

    // ── Worksheets → visuals ──
    const sheets = new Map<string, XmlElement>();
    for (const ws of childrenOf(childOf(root, "worksheets"), "worksheet"))
      sheets.set(ws.attrs["name"] ?? "", ws);
    const hidden = new Set(
      childrenOf(childOf(root, "windows"), "window")
        .filter((w) => w.attrs["hidden"] === "true")
        .map((w) => w.attrs["name"] ?? ""),
    );
    const sheetFilters = (
      ws: XmlElement,
      sheet: string,
    ): Array<{ token: Token; predicate: Predicate }> => {
      const out: Array<{ token: Token; predicate: Predicate }> = [];
      for (const f of childrenOf(childAt(ws, "table", "view"), "filter")) {
        const t = token(f.attrs["column"] ?? "");
        const target =
          t.kind === "dimension" ? ({ kind: "field", ref: t.field } as const) : undefined;
        const predicate = filterPredicate(f, target);
        if (predicate === undefined) {
          coverage.note(
            "filter_unmapped",
            { type: "visual", name: `${doc.name}: ${sheet}` },
            `a ${f.attrs["class"] ?? ""} filter on ${unbracket(`[${(f.attrs["column"] ?? "").split("].[").pop()}`)} was not mapped`,
          );
          continue;
        }
        out.push({ token: t, predicate });
      }
      return out;
    };
    const visualOf = (sheet: string, id: string, layout: Visual["layout"]): Visual | undefined => {
      const ws = sheets.get(sheet);
      if (ws === undefined) return undefined;
      const table = childOf(ws, "table");
      const rows = shelf(childOf(table, "rows")?.text);
      const cols = shelf(childOf(table, "cols")?.text);
      const encodings = descendants(childOf(table, "panes"), "encodings").flatMap((e) =>
        e.children.map((c) => token(c.attrs["column"] ?? "")),
      );
      const all = [...rows, ...cols, ...encodings];
      for (const t of all) {
        if (t.kind === "unresolved") {
          coverage.note(
            "unresolved_field",
            { type: "visual", name: `${doc.name}: ${sheet}` },
            `${t.text} was not found in the model`,
          );
        }
      }
      const markClass =
        descendants(childOf(table, "panes"), "mark")[0]?.attrs["class"] ?? "Automatic";
      const measures = all.flatMap((t) => (t.kind === "measure" ? [t.measure] : []));
      const dimensions = [
        ...new Set(all.flatMap((t) => (t.kind === "dimension" ? [t.field] : []))),
      ];
      const visual: Visual = {
        id,
        type: visualType(markClass, rows, cols, encodings),
        source_type: markClass,
        title:
          allText(
            childAt(ws, "layout-options", "title") ?? {
              name: "",
              attrs: {},
              children: [],
              text: "",
            },
          )
            .replace(/\s+/g, " ")
            .trim() || sheet,
        measures,
        dimensions,
        filters: sheetFilters(ws, sheet).map((f) => f.predicate),
        sort: [],
        layout,
        origin: { key: `worksheet:${sheet}`, path: doc.path },
      };
      for (const s of childrenOf(childAt(table, "view"), "sort")) {
        const using = s.attrs["using"] === undefined ? undefined : token(s.attrs["using"]);
        const direction = s.attrs["direction"] === "DESC" ? "desc" : "asc";
        if (using?.kind === "measure" && "metric" in using.measure) {
          visual.sort.push({ by: { metric: using.measure.metric }, direction });
        } else if (using === undefined) {
          const on = token(s.attrs["column"] ?? "");
          if (on.kind === "dimension") visual.sort.push({ by: { field: on.field }, direction });
        }
      }
      return visual;
    };

    // ── Dashboards → pages ──
    const pageIds = new SlugAllocator();
    const pages: Page[] = [];
    const onDashboard = new Set<string>();
    for (const [i, dash] of childrenOf(childOf(root, "dashboards"), "dashboard").entries()) {
      const name = dash.attrs["name"] ?? `Dashboard ${i + 1}`;
      const sizeEl = childOf(dash, "size");
      const width = Number(sizeEl?.attrs["maxwidth"] ?? sizeEl?.attrs["minwidth"]);
      const height = Number(sizeEl?.attrs["maxheight"] ?? sizeEl?.attrs["minheight"]);
      const size =
        Number.isFinite(width) && Number.isFinite(height) && width > 0
          ? { width, height }
          : SHEET_SIZE;
      const visualIds = new SlugAllocator();
      const slicerIds = new SlugAllocator();
      const page: Page = {
        id: pageIds.allocate(name),
        name,
        ordinal: i,
        size,
        filters: [],
        slicers: [],
        visuals: [],
        hidden: hidden.has(name),
        origin: { key: `dashboard:${name}`, path: doc.path },
      };
      for (const zone of descendants(childOf(dash, "zones"), "zone")) {
        const kind = zone.attrs["type-v2"] ?? zone.attrs["type"];
        const layout = {
          x: Math.round((Number(zone.attrs["x"] ?? 0) * size.width) / ZONE_UNITS),
          y: Math.round((Number(zone.attrs["y"] ?? 0) * size.height) / ZONE_UNITS),
          width: Math.round((Number(zone.attrs["w"] ?? 0) * size.width) / ZONE_UNITS),
          height: Math.round((Number(zone.attrs["h"] ?? 0) * size.height) / ZONE_UNITS),
        };
        const zoneName = zone.attrs["name"];
        if (kind === undefined && zoneName !== undefined && sheets.has(zoneName)) {
          const v = visualOf(zoneName, visualIds.allocate(zoneName), layout);
          if (v !== undefined) {
            page.visuals.push(v);
            onDashboard.add(zoneName);
          }
        } else if (kind === "text") {
          const text = allText(zone).replace(/\s+/g, " ").trim();
          page.visuals.push({
            id: visualIds.allocate("text"),
            type: "text",
            source_type: "text",
            measures: [],
            dimensions: [],
            filters: [],
            sort: [],
            text,
            layout,
            origin: { key: `zone:${zone.attrs["id"] ?? ""}`, path: doc.path },
          });
        } else if (kind === "filter") {
          const t = token(zone.attrs["param"] ?? "");
          if (t.kind !== "dimension") {
            coverage.note(
              "filter_unmapped",
              { type: "slicer", name: `${doc.name}: ${name}` },
              `the filter control on ${zone.attrs["param"] ?? ""} was not mapped`,
            );
            continue;
          }
          const slicer: Slicer = {
            id: slicerIds.allocate(t.field.split(".")[1] ?? "filter"),
            field: t.field,
            mode: slicerMode(zone.attrs["mode"], t),
          };
          const ws = zoneName === undefined ? undefined : sheets.get(zoneName);
          const preset =
            ws === undefined
              ? undefined
              : sheetFilters(ws, zoneName ?? "").find(
                  (f) => f.token.kind === "dimension" && f.token.field === t.field,
                );
          if (preset !== undefined) slicer.default = preset.predicate;
          page.slicers.push(slicer);
        } else if (kind === "paramctrl") {
          coverage.note(
            "parameter_control",
            { type: "slicer", name: `${doc.name}: ${name}` },
            `a parameter control for ${zone.attrs["param"] ?? ""}; parameters are in the model, not mapped as slicers`,
          );
        }
      }
      pages.push(page);
    }
    // Worksheets on no dashboard: one page each.
    for (const [sheet] of [...sheets].filter(([s]) => !onDashboard.has(s))) {
      const visual = visualOf(sheet, "sheet", { x: 0, y: 0, ...SHEET_SIZE });
      if (visual === undefined) continue;
      pages.push({
        id: pageIds.allocate(sheet),
        name: sheet,
        ordinal: pages.length,
        size: SHEET_SIZE,
        filters: [],
        slicers: [],
        visuals: [visual],
        hidden: hidden.has(sheet),
        origin: { key: `worksheet:${sheet}`, path: doc.path },
      });
    }
    reports.push({
      id: reportIds.allocate(doc.name),
      name: doc.name,
      filters: [],
      pages,
      origin: { key: `workbook:${doc.name}`, path: doc.path },
    });
  }
  return { presentation: { reports }, entries: coverage.entries() };
}

function visualType(mark: string, rows: Token[], cols: Token[], encodings: Token[]): VisualType {
  const has = (ts: Token[], kind: Token["kind"]) => ts.some((t) => t.kind === kind);
  if (mark === "Multipolygon" || mark === "Map" || has([...rows, ...cols], "generated"))
    return "map";
  const rowMeasure = has(rows, "measure");
  const colMeasure = has(cols, "measure");
  const orient = (): VisualType => (colMeasure && !rowMeasure ? "bar" : "column");
  switch (mark) {
    case "Bar":
      return orient();
    case "Line":
      return "line";
    case "Area":
      return "area";
    case "Pie":
      return "pie";
    case "Text":
      return "table";
    case "Square":
      return rows.length === 0 && cols.length === 0 ? "treemap" : "other";
    case "Circle":
    case "Shape":
      return rowMeasure && colMeasure ? "scatter" : "other";
    case "Automatic": {
      if (!rowMeasure && !colMeasure) return has(encodings, "measure") ? "table" : "other";
      const dims = [...rows, ...cols].filter((t) => t.kind === "dimension");
      if (dims.length === 0) return "card";
      if (dims.some((t) => t.kind === "dimension" && t.time)) return "line";
      return orient();
    }
  }
  return "other";
}

function slicerMode(mode: string | undefined, t: Token): Slicer["mode"] {
  if (t.kind === "dimension" && t.time) return "range";
  switch (mode) {
    case "checkdropdown":
    case "checklist":
      return "multi";
    case "dropdown":
    case "radiolist":
    case "slider":
      return "single";
    case "typein":
    case "pattern":
      return "search";
  }
  return "unknown";
}
