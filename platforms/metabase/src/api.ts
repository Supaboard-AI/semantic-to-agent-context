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

/** The raw bundle payload. */
export interface MetabasePayload {
  databases: Array<MbDatabase & { tables: MbTable[] }>;
  segments: MbSegment[];
  cards: MbCard[];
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
  if (path === "/api/card") return trimCards(body);
  if (/^\/api\/card\/\d+$/.test(path)) return trimCard(body);
  throw new Error(`no trim function for ${method} ${path}`);
}
