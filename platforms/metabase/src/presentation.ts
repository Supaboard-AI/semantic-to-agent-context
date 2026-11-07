/**
 * Metabase dashboards → reports, pages (tabs) and visuals (dashcards), ADR-11. Field and metric
 * references resolve through the normalized model's origin keys (`field:<id>`, `column:<name>`,
 * `table:<id>`, `card:<id>`, `segment:<id>`), so nothing from `extract` has to be read again.
 */
import {
  compareCodeUnits as cmp,
  type DriverContext,
  type FieldRef,
  fieldRef,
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
import { CoverageCollector, fetchJson, requireSecret } from "@s2ac/platforms-shared";
import {
  type MbDashboard,
  type MbDashcard,
  type MetabasePresentationPayload,
  trimDashboard,
  trimDashboards,
} from "./api.ts";
import { isMbql5 } from "./extract.ts";
import { legacyFromMbql5, Mbql } from "./mbql.ts";

/** Metabase `display` → visual type. Metabase "bar" is vertical (column); "row" is horizontal. */
const DISPLAYS: Record<string, VisualType> = {
  bar: "column",
  row: "bar",
  line: "line",
  area: "area",
  combo: "combo",
  pie: "pie",
  scatter: "scatter",
  table: "table",
  object: "table",
  pivot: "matrix",
  scalar: "card",
  smartscalar: "kpi",
  progress: "gauge",
  gauge: "gauge",
  map: "map",
  funnel: "funnel",
  waterfall: "waterfall",
  text: "text",
  heading: "text",
};

export async function extractPresentation(
  source: SourceConfig,
  ctx: DriverContext,
): Promise<RawBundle<MetabasePresentationPayload>> {
  if (source.input.kind !== "api") {
    throw new Error(`source "${source.id}": the Metabase driver reads the API; set \`url\``);
  }
  const headers = { "x-api-key": requireSecret(ctx, source, "api_key") };
  const base = source.input.url.replace(/\/+$/, "");
  const get = (path: string) => fetchJson(ctx.fetch, `${base}${path}`, { headers });
  const coverage = new CoverageCollector("mb");
  const dashboards: MbDashboard[] = [];
  let list: Array<{ id: number; name: string; archived?: boolean }> = [];
  try {
    list = trimDashboards(await get("/api/dashboard")).filter((d) => !d.archived);
  } catch (error) {
    coverage.httpError(error, { type: "dashboard", name: "dashboards" });
  }
  ctx.log?.(`${list.length} dashboard(s)`);
  for (const d of list.sort((a, b) => a.id - b.id)) {
    try {
      dashboards.push(trimDashboard(await get(`/api/dashboard/${d.id}`)));
    } catch (error) {
      coverage.httpError(error, { type: "dashboard", name: d.name });
    }
  }
  return {
    platform: "metabase",
    source: source.id,
    format: "metabase-api-dashboards",
    payload: { dashboards },
    gaps: coverage.entries(),
  };
}

type Legacy = Record<string, unknown>;

export function normalizePresentation(
  raw: RawBundle<MetabasePresentationPayload>,
  model: SemanticModel,
): PresentationResult {
  const coverage = new CoverageCollector("mb");
  const index = originIndex(model);
  const reportIds = new SlugAllocator();
  const reports: Report[] = [...raw.payload.dashboards]
    .sort((a, b) => cmp(a.name, b.name) || a.id - b.id)
    .map((dashboard) => {
      const tabs = [...(dashboard.tabs ?? [])].sort(
        (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id,
      );
      const groups =
        tabs.length > 0
          ? tabs.map((t) => ({
              name: t.name,
              key: `tab:${t.id}`,
              cards: dashboard.dashcards.filter((c) => c.dashboard_tab_id === t.id),
            }))
          : [{ name: dashboard.name, key: undefined, cards: dashboard.dashcards }];
      const pageIds = new SlugAllocator();
      const pages: Page[] = groups.map((group, ordinal) => ({
        id: pageIds.allocate(group.name),
        name: group.name,
        ordinal,
        // Metabase lays cards out on a 24-column grid.
        size: { width: 24, height: Math.max(0, ...group.cards.map((c) => c.row + c.size_y)) },
        filters: [],
        slicers: slicers(dashboard, group.cards, index, coverage),
        visuals: visuals(dashboard, group.cards, index, coverage),
        hidden: false,
        ...(group.key ? { origin: { key: group.key } } : {}),
      }));
      return {
        id: reportIds.allocate(dashboard.name),
        name: dashboard.name,
        ...(dashboard.description ? { description: dashboard.description } : {}),
        filters: [],
        pages,
        ...(dashboard.view_count != null ? { usage: { views: dashboard.view_count } } : {}),
        origin: { key: `dashboard:${dashboard.id}` },
      };
    });
  return { presentation: { reports }, entries: coverage.entries() };
}

function visuals(
  dashboard: MbDashboard,
  cards: MbDashcard[],
  index: OriginIndex,
  coverage: CoverageCollector,
): Visual[] {
  const ids = new SlugAllocator();
  return [...cards]
    .sort((a, b) => a.row - b.row || a.col - b.col || a.id - b.id)
    .map((dc) => {
      const display = dc.card?.display ?? dc.visualization_settings?.virtual_card?.display ?? "";
      const title = dc.visualization_settings?.["card.title"] ?? dc.card?.name;
      const text = dc.card === undefined ? dc.visualization_settings?.text : undefined;
      const visual: Visual = {
        id: ids.allocate(title ?? `${display} ${dc.id}`),
        type: DISPLAYS[display] ?? "other",
        source_type: display,
        ...(title ? { title } : {}),
        ...(text ? { text } : {}),
        measures: [],
        dimensions: [],
        filters: [],
        sort: [],
        layout: { x: dc.col, y: dc.row, width: dc.size_x, height: dc.size_y },
        origin: { key: `dashcard:${dc.id}` },
      };
      if (dc.card === undefined) return visual;
      const object = { type: "visual", name: `${dashboard.name} / ${title ?? dc.id}` };
      // A metric card shown as is: the visual is that metric.
      const own = dc.card.id !== undefined ? index.metrics.get(dc.card.id) : undefined;
      const query = legacyQuery(dc.card.dataset_query);
      if (query === undefined) {
        if (own !== undefined) return { ...visual, measures: [{ metric: own }] };
        coverage.note(
          "native_visual",
          object,
          isNative(dc.card.dataset_query)
            ? "a native query card: only its layout is kept"
            : "a query Metabase stores in a form we don't read: only its layout is kept",
        );
        return visual;
      }
      const stages = (dc.card.dataset_query as { stages?: unknown[] })?.stages?.length ?? 0;
      if (stages > 1) {
        coverage.partial(
          "later_stages",
          object,
          `${stages - 1} later query stage(s), e.g. filters on the aggregated result, are not mapped`,
        );
      }
      const source = index.source(query["source-table"]);
      const mbql = new Mbql({
        field: (id) => index.fields.get(id),
        namedField: (name) =>
          source?.card === undefined ? undefined : index.columns.get(source.card)?.get(name),
        segment: (id) => index.segments.get(id),
        metric: (id) => index.metrics.get(id),
      });
      const aggregations = Array.isArray(query["aggregation"]) ? query["aggregation"] : [];
      const measures: VisualMeasure[] =
        own !== undefined
          ? [{ metric: own }]
          : source === undefined
            ? []
            : aggregations.map((a) => {
                const expr = mbql.aggregation(a, source.dataset);
                return expr.op === "metric" ? { metric: expr.metric } : { ir: expr };
              });
      const dimensions = ((query["breakout"] as unknown[] | undefined) ?? []).flatMap(
        (b) => mbql.fieldRef(b) ?? [],
      );
      const filters: Predicate[] =
        own === undefined && query["filter"] !== undefined ? [mbql.predicate(query["filter"])] : [];
      const sort = ((query["order-by"] as unknown[] | undefined) ?? []).flatMap(
        (o): Visual["sort"] => {
          const [direction, target] = o as ["asc" | "desc", unknown];
          if (Array.isArray(target) && target[0] === "aggregation") {
            const m = measures[target[1] as number];
            return m && "metric" in m ? [{ by: { metric: m.metric }, direction }] : [];
          }
          const field = mbql.fieldRef(target);
          return field ? [{ by: { field }, direction }] : [];
        },
      );
      const limit = query["limit"];
      const top = sort[0]?.by;
      if (mbql.reasons.length > 0)
        coverage.unmapped("mbql_unmapped", object, mbql.reasons.join("; "));
      return {
        ...visual,
        measures,
        dimensions,
        filters,
        sort,
        ...(typeof limit === "number"
          ? { top_n: { n: limit, ...(top && "metric" in top ? { by: top } : {}) } }
          : {}),
      };
    });
}

/** One slicer per dashboard parameter wired to a field on a card on this page. */
function slicers(
  dashboard: MbDashboard,
  cards: MbDashcard[],
  index: OriginIndex,
  coverage: CoverageCollector,
): Slicer[] {
  const ids = new SlugAllocator();
  return (dashboard.parameters ?? []).flatMap((p) => {
    const targets = cards.flatMap((c) =>
      (c.parameter_mappings ?? []).filter((m) => m.parameter_id === p.id).map((m) => m.target),
    );
    if (targets.length === 0) return [];
    const field = targets.map((t) => index.target(t)).find((f) => f !== undefined);
    if (field === undefined) {
      coverage.unmapped(
        "parameter_unmapped",
        { type: "slicer", name: `${dashboard.name} / ${p.name}` },
        `filter "${p.type}" isn't wired to a known field`,
      );
      return [];
    }
    return [{ id: ids.allocate(p.name), title: p.name, field, mode: slicerMode(p.type) }];
  });
}

function slicerMode(type: string): Slicer["mode"] {
  if (type === "date/relative" || type === "date/all-options") return "relative_date";
  if (type === "date/range" || type === "number/between") return "range";
  if (type.endsWith("/contains") || type.endsWith("/starts-with") || type.endsWith("/ends-with"))
    return "search";
  if (type === "date/single" || type === "date/month-year" || type === "date/quarter-year")
    return "single";
  if (
    type === "category" ||
    type.startsWith("string/") ||
    type.startsWith("number/") ||
    type === "id"
  )
    return "multi";
  return "unknown";
}

/**
 * Legacy `{source-table, …}` from a card's query, legacy or MBQL 5; undefined for native. A
 * visual's measures and dimensions are in the first stage, so later stages are left out.
 */
function legacyQuery(datasetQuery: unknown): Legacy | undefined {
  if (isMbql5(datasetQuery)) return legacyFromMbql5(datasetQuery, { firstStage: true });
  const q = datasetQuery as { type?: string; query?: Legacy } | undefined;
  return q?.type === "query" ? q.query : undefined;
}

interface OriginIndex {
  fields: Map<number, FieldRef>;
  columns: Map<number, Map<string, FieldRef>>;
  metrics: Map<number, string>;
  segments: Map<number, Predicate>;
  source(sourceTable: unknown): { dataset: string; card?: number } | undefined;
  /** A parameter target `["dimension", ["field", …]]` → field. */
  target(target: unknown): FieldRef | undefined;
}

function originIndex(model: SemanticModel): OriginIndex {
  const num = (key: string | undefined, kind: string) => {
    const m = key === undefined ? null : new RegExp(`^${kind}:(\\d+)$`).exec(key);
    return m ? Number(m[1]) : undefined;
  };
  const fields = new Map<number, FieldRef>();
  const columns = new Map<number, Map<string, FieldRef>>();
  const tables = new Map<number, string>();
  const cards = new Map<number, string>();
  for (const d of model.datasets) {
    const table = num(d.origin?.key, "table");
    const card = num(d.origin?.key, "card");
    if (table !== undefined) tables.set(table, d.id);
    if (card !== undefined) cards.set(card, d.id);
    const byName = new Map<string, FieldRef>();
    for (const f of d.fields) {
      const id = num(f.origin?.key, "field");
      if (id !== undefined) fields.set(id, fieldRef(d.id, f.id));
      const column = /^column:(.+)$/.exec(f.origin?.key ?? "")?.[1];
      if (column !== undefined) byName.set(column, fieldRef(d.id, f.id));
    }
    if (card !== undefined) columns.set(card, byName);
  }
  const metrics = new Map<number, string>();
  for (const m of model.metrics) {
    const card = num(m.origin?.key, "card");
    if (card !== undefined) metrics.set(card, m.id);
  }
  const segments = new Map<number, Predicate>();
  for (const f of model.named_filters) {
    const id = num(f.origin?.key, "segment");
    if (id !== undefined) segments.set(id, f.predicate);
  }
  const resolve = (clause: unknown, sourceCard?: number): FieldRef | undefined => {
    if (!Array.isArray(clause) || clause[0] !== "field") return undefined;
    // Legacy `["field", id|name, opts]`, or MBQL 5 `["field", opts, id|name]`.
    const ref = typeof clause[1] === "object" && clause[1] !== null ? clause[2] : clause[1];
    if (typeof ref === "number") return fields.get(ref);
    return typeof ref === "string" && sourceCard !== undefined
      ? columns.get(sourceCard)?.get(ref)
      : undefined;
  };
  return {
    fields,
    columns,
    metrics,
    segments,
    source(sourceTable) {
      if (typeof sourceTable === "number") {
        const dataset = tables.get(sourceTable);
        return dataset === undefined ? undefined : { dataset };
      }
      const card =
        typeof sourceTable === "string" ? /^card__(\d+)$/.exec(sourceTable)?.[1] : undefined;
      const dataset = card === undefined ? undefined : cards.get(Number(card));
      return dataset === undefined ? undefined : { dataset, card: Number(card) };
    },
    target(target) {
      if (!Array.isArray(target) || target[0] !== "dimension") return undefined;
      return resolve(target[1]);
    },
  };
}

function isNative(datasetQuery: unknown): boolean {
  const q = datasetQuery as { type?: string; stages?: Array<{ "lib/type"?: string }> } | undefined;
  return q?.type === "native" || q?.stages?.[0]?.["lib/type"] === "mbql.stage/native";
}
