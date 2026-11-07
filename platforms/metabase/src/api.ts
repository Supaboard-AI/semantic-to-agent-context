/**
 * The Metabase API responses the driver reads, trimmed at the door (docs/plans/platforms.md §9):
 * each `trim*` keeps only the fields the driver uses, so creators, e-mails, connection `details`
 * and field values never reach the raw bundle or a saved sample. Trimming is idempotent, so a
 * trimmed sample replays through `extract` unchanged.
 */

export interface MbDatabase {
  id: number;
  name: string;
  engine: string;
  description?: string | null;
  /** Only `host` and `dbname` are kept; the rest of `details` holds connection secrets. */
  details?: { host?: string; dbname?: string };
}

export interface MbField {
  id: number;
  name: string;
  display_name?: string;
  description?: string | null;
  base_type?: string;
  semantic_type?: string | null;
  fk_target_field_id?: number | null;
  visibility_type?: string | null;
  position?: number;
  /** `list` when Metabase keeps the field's distinct values (`GET /api/field/:id/values`). */
  has_field_values?: string | null;
}

/** At most this many values are kept per field. */
export const MAX_FIELD_VALUES = 20;

/** `GET /api/field/:id/values`, trimmed to text, at most `MAX_FIELD_VALUES`. */
export interface MbFieldValues {
  field_id: number;
  values: string[];
  /** Metabase has more values than were kept. */
  more?: boolean;
}

export interface MbTable {
  id: number;
  name: string;
  schema?: string | null;
  display_name?: string;
  description?: string | null;
  entity_type?: string | null;
  visibility_type?: string | null;
  fields: MbField[];
}

export interface MbMetadata {
  id: number;
  tables: MbTable[];
}

export interface MbSegment {
  id: number;
  name: string;
  description?: string | null;
  table_id: number;
  /** MBQL: `{source-table, filter}` in legacy form. */
  definition: unknown;
  archived?: boolean;
}

/** A `result_metadata` column. */
export interface MbColumn {
  name: string;
  display_name?: string;
  description?: string | null;
  base_type?: string;
  semantic_type?: string | null;
  fk_target_field_id?: number | null;
}

export interface MbCard {
  id: number;
  name: string;
  description?: string | null;
  type: string;
  archived?: boolean;
  database_id?: number | null;
  dataset_query: unknown;
  result_metadata?: MbColumn[] | null;
  view_count?: number | null;
  /** Pro/Enterprise: an official collection. */
  collection?: { authority_level?: string | null } | null;
  /** Pro/Enterprise: content verification. */
  moderation_reviews?: Array<{ status?: string | null; most_recent?: boolean }> | null;
}

/** `POST /api/dataset/native`: SQL text, or a MongoDB pipeline with its collection. */
export interface MbCompiled {
  query: unknown;
  collection?: string;
}

/** A Data Studio measure (0.59+): a saved aggregation on a table, stored as MBQL 5. */
export interface MbMeasure {
  id: number;
  name: string;
  description?: string | null;
  table_id: number;
  definition: unknown;
  archived?: boolean;
}

/** A glossary term (0.59+). */
export interface MbGlossaryTerm {
  id: number;
  term: string;
  definition?: string | null;
}

/** The raw bundle payload. */
export interface MetabasePayload {
  databases: Array<MbDatabase & { tables: MbTable[] }>;
  segments: MbSegment[];
  cards: MbCard[];
  /** Distinct values of `list` fields, by field ID. */
  field_values?: Record<string, MbFieldValues>;
  /** Absent before 0.59, or when the instance has no Data Studio content. */
  measures?: MbMeasure[];
  glossary?: MbGlossaryTerm[];
  /** Compiled queries by card ID. */
  compiled: Record<string, MbCompiled>;
}

// ── Trimming ────────────────────────────────────────────────────────────────────────────────

type AnyRecord = Record<string, unknown>;

function pick<T>(value: unknown, keys: readonly string[]): T {
  const record = (value ?? {}) as AnyRecord;
  const out: AnyRecord = {};
  for (const k of keys) if (record[k] !== undefined) out[k] = record[k];
  return out as T;
}

const DATABASE_KEYS = ["id", "name", "engine", "description"] as const;
const FIELD_KEYS = [
  "id",
  "name",
  "display_name",
  "description",
  "base_type",
  "semantic_type",
  "fk_target_field_id",
  "visibility_type",
  "position",
  "has_field_values",
] as const;
const TABLE_KEYS = [
  "id",
  "name",
  "schema",
  "display_name",
  "description",
  "entity_type",
  "visibility_type",
] as const;
const SEGMENT_KEYS = ["id", "name", "description", "table_id", "definition", "archived"] as const;
const COLUMN_KEYS = [
  "name",
  "display_name",
  "description",
  "base_type",
  "semantic_type",
  "fk_target_field_id",
] as const;
const CARD_KEYS = [
  "id",
  "name",
  "description",
  "type",
  "archived",
  "database_id",
  "dataset_query",
  "view_count",
] as const;

/** `GET /api/database`: `{data, total}`, or a bare array on old versions. */
export function trimDatabases(body: unknown): MbDatabase[] {
  const list = Array.isArray(body) ? body : (((body as AnyRecord)?.["data"] as unknown[]) ?? []);
  return list.map((db) => {
    const out = pick<MbDatabase>(db, DATABASE_KEYS);
    const details = pick<{ host?: string; dbname?: string }>((db as AnyRecord)["details"], [
      "host",
      "dbname",
    ]);
    if (Object.keys(details).length > 0) out.details = details;
    return out;
  });
}

/** `GET /api/database/:id/metadata`. Segments and legacy metrics come from their own lists. */
export function trimMetadata(body: unknown): MbMetadata {
  const tables = ((body as AnyRecord)?.["tables"] as unknown[]) ?? [];
  return {
    id: (body as AnyRecord)["id"] as number,
    tables: tables.map((t) => ({
      ...pick<Omit<MbTable, "fields">>(t, TABLE_KEYS),
      fields: (((t as AnyRecord)["fields"] as unknown[]) ?? []).map((f) =>
        pick<MbField>(f, FIELD_KEYS),
      ),
    })),
  };
}

export function trimSegments(body: unknown): MbSegment[] {
  return ((body as unknown[]) ?? []).map((s) => pick<MbSegment>(s, SEGMENT_KEYS));
}

export function trimCard(card: unknown): MbCard {
  const record = card as AnyRecord;
  const out = pick<MbCard>(card, CARD_KEYS);
  const columns = record["result_metadata"];
  if (Array.isArray(columns)) out.result_metadata = columns.map((c) => pick(c, COLUMN_KEYS));
  const level = (record["collection"] as AnyRecord | null | undefined)?.["authority_level"];
  if (typeof level === "string") out.collection = { authority_level: level };
  const reviews = record["moderation_reviews"];
  if (Array.isArray(reviews) && reviews.length > 0) {
    out.moderation_reviews = reviews.map((r) => pick(r, ["status", "most_recent"]));
  }
  return out;
}

export function trimCards(body: unknown): MbCard[] {
  return ((body as unknown[]) ?? []).map(trimCard);
}

/**
 * `{field_id, values: [[v] | [v, remapped]], has_more_values}`. Idempotent: an already trimmed
 * body (`values` as strings, `more`) passes through unchanged, so saved samples replay.
 */
export function trimFieldValues(body: unknown): MbFieldValues {
  const b = (body ?? {}) as AnyRecord;
  const raw = Array.isArray(b["values"]) ? (b["values"] as unknown[]) : [];
  const values = raw
    .map((v) => (Array.isArray(v) ? v[0] : v))
    .filter((v) => v !== null && v !== undefined)
    .map(String);
  const more =
    b["has_more_values"] === true || b["more"] === true || values.length > MAX_FIELD_VALUES;
  return {
    field_id: b["field_id"] as number,
    values: values.slice(0, MAX_FIELD_VALUES),
    ...(more ? { more: true } : {}),
  };
}

/** `GET /api/measure`: a bare array, unarchived only. */
export function trimMeasures(body: unknown): MbMeasure[] {
  return ((body as unknown[]) ?? []).map((m) =>
    pick<MbMeasure>(m, ["id", "name", "description", "table_id", "definition", "archived"]),
  );
}

/** `GET /api/glossary`: `{data, can_write}`; creators are dropped. */
export function trimGlossary(body: unknown): MbGlossaryTerm[] {
  const list = Array.isArray(body) ? body : (((body as AnyRecord)?.["data"] as unknown[]) ?? []);
  return list.map((g) => pick<MbGlossaryTerm>(g, ["id", "term", "definition"]));
}

export function trimCompiled(body: unknown): MbCompiled {
  return pick<MbCompiled>(body, ["query", "collection"]);
}

/** The trim function for a request, by method and path; the capture script uses it too. */
export function trimResponse(method: string, path: string, body: unknown): unknown {
  if (method === "POST" && path === "/api/dataset/native") return trimCompiled(body);
  if (method !== "GET") throw new Error(`no trim function for ${method} ${path}`);
  if (path === "/api/database") return trimDatabases(body);
  if (/^\/api\/database\/\d+\/metadata$/.test(path)) return trimMetadata(body);
  if (path === "/api/segment") return trimSegments(body);
  if (path === "/api/measure") return trimMeasures(body);
  if (/^\/api\/field\/\d+\/values$/.test(path)) return trimFieldValues(body);
  if (path === "/api/glossary") return trimGlossary(body);
  if (path === "/api/card") return trimCards(body);
  if (/^\/api\/card\/\d+$/.test(path)) return trimCard(body);
  if (path === "/api/dashboard") return trimDashboards(body);
  if (/^\/api\/dashboard\/\d+$/.test(path)) return trimDashboard(body);
  throw new Error(`no trim function for ${method} ${path}`);
}

// ── Dashboards (extractPresentation) ────────────────────────────────────────────────────────

export interface MbDashcard {
  id: number;
  card_id?: number | null;
  dashboard_tab_id?: number | null;
  row: number;
  col: number;
  size_x: number;
  size_y: number;
  card?: { id?: number; name?: string; display?: string; type?: string; dataset_query?: unknown };
  parameter_mappings?: Array<{ parameter_id: string; card_id?: number; target?: unknown }>;
  /** Only the title override, a virtual card's display and a text card's markdown are kept. */
  visualization_settings?: {
    "card.title"?: string;
    virtual_card?: { display?: string };
    text?: string;
  };
}

export interface MbDashboard {
  id: number;
  name: string;
  description?: string | null;
  view_count?: number | null;
  tabs?: Array<{ id: number; name: string; position?: number }>;
  parameters?: Array<{ id: string; name: string; slug?: string; type: string }>;
  dashcards: MbDashcard[];
}

export interface MetabasePresentationPayload {
  dashboards: MbDashboard[];
}

/** `GET /api/dashboard`: id and archived flag only; details come from `GET /api/dashboard/:id`. */
export function trimDashboards(
  body: unknown,
): Array<{ id: number; name: string; archived?: boolean }> {
  const list = Array.isArray(body) ? body : (((body as AnyRecord)?.["data"] as unknown[]) ?? []);
  return list.map((d) => pick(d, ["id", "name", "archived"]));
}

/** `GET /api/dashboard/:id`. Parameter defaults and card results are dropped (they hold data). */
export function trimDashboard(body: unknown): MbDashboard {
  const d = body as AnyRecord;
  const out = pick<MbDashboard>(d, ["id", "name", "description", "view_count"]);
  const tabs = d["tabs"];
  if (Array.isArray(tabs) && tabs.length > 0) {
    out.tabs = tabs.map((t) => pick(t, ["id", "name", "position"]));
  }
  const parameters = d["parameters"];
  if (Array.isArray(parameters) && parameters.length > 0) {
    out.parameters = parameters.map((p) => pick(p, ["id", "name", "slug", "type"]));
  }
  out.dashcards = (((d["dashcards"] ?? d["ordered_cards"]) as unknown[]) ?? []).map((c) => {
    const card = c as AnyRecord;
    const dc = pick<MbDashcard>(card, [
      "id",
      "card_id",
      "dashboard_tab_id",
      "row",
      "col",
      "size_x",
      "size_y",
    ]);
    if (card["card"] && card["card_id"] != null) {
      dc.card = pick(card["card"], ["id", "name", "display", "type", "dataset_query"]);
    }
    const mappings = card["parameter_mappings"];
    if (Array.isArray(mappings) && mappings.length > 0) {
      dc.parameter_mappings = mappings.map((m) => pick(m, ["parameter_id", "card_id", "target"]));
    }
    const settings = (card["visualization_settings"] ?? {}) as AnyRecord;
    const title = settings["card.title"];
    const virtual = (settings["virtual_card"] as AnyRecord | undefined)?.["display"];
    const text = settings["text"];
    if (typeof title === "string" || typeof virtual === "string") {
      dc.visualization_settings = {
        ...(typeof title === "string" ? { "card.title": title } : {}),
        ...(typeof virtual === "string" ? { virtual_card: { display: virtual } } : {}),
        ...(typeof virtual === "string" && typeof text === "string" ? { text } : {}),
      };
    }
    return dc;
  });
  return out;
}
