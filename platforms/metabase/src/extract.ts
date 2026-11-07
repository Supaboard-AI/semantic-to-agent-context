/** Reads a Metabase instance over its REST API (docs/plans/platforms.md §9). */
import type { DriverContext, RawBundle, SourceConfig } from "@s2ac/core";
import { CoverageCollector, fetchJson, HttpError, requireSecret } from "@s2ac/platforms-shared";
import {
  type MbCard,
  type MbCompiled,
  type MbFieldValues,
  type MetabasePayload,
  trimCard,
  trimCards,
  trimCompiled,
  trimDatabases,
  trimFieldValues,
  trimGlossary,
  trimMeasures,
  trimMetadata,
  trimSegments,
} from "./api.ts";

export const RAW_FORMAT = "metabase-api";

/** Field visibility that keeps a field out of the model entirely (normalize skips it too). */
export const LEFT_OUT = new Set(["sensitive", "retired"]);

export async function extract(
  source: SourceConfig,
  ctx: DriverContext,
): Promise<RawBundle<MetabasePayload>> {
  if (source.input.kind !== "api") {
    throw new Error(`source "${source.id}": the Metabase driver reads the API; set \`url\``);
  }
  const key = requireSecret(ctx, source, "api_key");
  const base = source.input.url.replace(/\/+$/, "");
  const headers = { "x-api-key": key };
  const get = (path: string) => fetchJson(ctx.fetch, `${base}${path}`, { headers });
  const coverage = new CoverageCollector("mb");
  const log = (line: string) => ctx.log?.(line);

  // Without the database list there is nothing to read, so its failure fails the build.
  const list = trimDatabases(await get("/api/database")).sort((a, b) => a.id - b.id);
  log(`${list.length} database(s)`);
  const databases: MetabasePayload["databases"] = [];
  for (const db of list) {
    try {
      const { tables } = trimMetadata(await get(`/api/database/${db.id}/metadata`));
      log(`database "${db.name}" (${db.engine}): ${tables.length} table(s)`);
      databases.push({ ...db, tables });
    } catch (error) {
      coverage.httpError(error, { type: "database", name: db.name });
    }
  }

  // Distinct values of `list` fields on visible tables (sensitive and retired fields excluded).
  const listFields = databases
    .flatMap((db) => db.tables)
    .filter((t) => !t.visibility_type)
    .flatMap((t) =>
      t.fields
        .filter((f) => f.has_field_values === "list" && !LEFT_OUT.has(f.visibility_type ?? ""))
        .map((f) => ({ id: f.id, name: `${t.name}.${f.name}` })),
    )
    .sort((a, b) => a.id - b.id);
  const field_values: Record<string, MbFieldValues> = {};
  if (listFields.length > 0) log(`reading values of ${listFields.length} field(s)`);
  for (const f of listFields) {
    try {
      field_values[f.id] = trimFieldValues(await get(`/api/field/${f.id}/values`));
    } catch (error) {
      coverage.httpError(error, { type: "field", name: f.name });
    }
  }

  let segments: MetabasePayload["segments"] = [];
  try {
    segments = trimSegments(await get("/api/segment")).filter((s) => !s.archived);
  } catch (error) {
    coverage.httpError(error, { type: "segment", name: "segments" });
  }

  let cards: MbCard[] = [];
  try {
    cards = trimCards(await get("/api/card?f=all"))
      .filter((c) => !c.archived)
      .sort((a, b) => a.id - b.id);
  } catch (error) {
    coverage.httpError(error, { type: "card", name: "cards" });
  }

  // Data Studio (0.59+). A 404 on both means an older Metabase: one note, not two errors.
  const dataStudio = async <T>(path: string, trim: (body: unknown) => T[], name: string) => {
    try {
      return trim(await get(path));
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined;
      coverage.httpError(error, { type: name, name: `${name}s` });
      return [];
    }
  };
  const measures = (await dataStudio("/api/measure", trimMeasures, "measure"))?.filter(
    (m) => !m.archived,
  );
  const glossary = await dataStudio("/api/glossary", trimGlossary, "glossary term");
  if (measures === undefined && glossary === undefined) {
    coverage.note(
      "no_data_studio",
      { type: "source", name: source.id },
      "no measures or glossary: Data Studio needs Metabase 0.59+",
    );
  }

  const count = (type: string) => cards.filter((c) => c.type === type).length;
  log(
    `${segments.length} segment(s)${measures ? `, ${measures.length} measure(s)` : ""}${glossary ? `, ${glossary.length} glossary term(s)` : ""}; ${cards.length} card(s): ${count("metric")} metric(s), ${count("model")} model(s), ${count("question")} question(s)`,
  );

  // Cards stored as MBQL 5 are read again in legacy form, which the IR mapping understands. Only
  // the cards normalize uses: metrics, models, and questions that aggregate a metric card.
  const metricIds = new Set(cards.filter((c) => c.type === "metric").map((c) => c.id));
  const reread = new Set(cards.filter((c) => needsLegacy(c, metricIds)).map((c) => c.id));
  if (reread.size > 0) log(`re-reading ${reread.size} card(s) stored as MBQL 5 in legacy form`);
  for (const [i, card] of cards.entries()) {
    if (!reread.has(card.id)) continue;
    try {
      cards[i] = trimCard(await get(`/api/card/${card.id}?legacy-mbql=true`));
    } catch (error) {
      coverage.httpError(error, { type: "card", name: card.name });
    }
  }

  const metricCards = new Set(cards.filter((c) => c.type === "metric").map((c) => c.id));
  const compiled: Record<string, MbCompiled> = {};
  // Cards by ID; measures by `measure-<id>` (their definition is a full MBQL 5 query).
  const toCompile = [
    ...cards
      .filter((c) => needsCompile(c, metricCards))
      .map((c) => ({ key: String(c.id), name: c.name, query: c.dataset_query })),
    ...(measures ?? []).map((m) => ({ key: `measure-${m.id}`, name: m.name, query: m.definition })),
  ];
  if (toCompile.length > 0) log(`compiling ${toCompile.length} quer(ies) with /api/dataset/native`);
  for (const item of toCompile) {
    try {
      compiled[item.key] = trimCompiled(
        await fetchJson(ctx.fetch, `${base}/api/dataset/native`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(item.query),
        }),
      );
    } catch (error) {
      coverage.httpError(error, { type: "card", name: item.name });
    }
  }

  return {
    platform: "metabase",
    source: source.id,
    format: RAW_FORMAT,
    payload: {
      databases,
      segments,
      cards,
      compiled,
      ...(listFields.length > 0 ? { field_values } : {}),
      ...(measures ? { measures } : {}),
      ...(glossary ? { glossary } : {}),
    },
    gaps: coverage.entries(),
  };
}

/** MBQL 5 has `stages`; legacy MBQL has `type: "query" | "native"`. */
export function isMbql5(query: unknown): boolean {
  return typeof query === "object" && query !== null && "stages" in query;
}

/** An MBQL 5 card normalize needs in legacy form. */
export function needsLegacy(card: MbCard, metricCards: ReadonlySet<number>): boolean {
  if (!isMbql5(card.dataset_query)) return false;
  if (card.type === "metric" || card.type === "model") return true;
  return card.type === "question" && usesMetricCard(card.dataset_query, metricCards);
}

/** MBQL metrics and models, and questions that aggregate a metric card, get a compiled query. */
export function needsCompile(card: MbCard, metricCards: ReadonlySet<number>): boolean {
  const query = card.dataset_query as { type?: string; query?: { aggregation?: unknown } };
  if (query?.type !== "query") return false;
  if (card.type === "metric" || card.type === "model") return true;
  return card.type === "question" && usesMetricCard(query.query?.aggregation, metricCards);
}

export function usesMetricCard(value: unknown, metricCards: ReadonlySet<number>): boolean {
  if (!Array.isArray(value)) {
    // MBQL 5 nests clauses in objects (`stages`, `aggregation`).
    return typeof value === "object" && value !== null
      ? Object.values(value).some((v) => usesMetricCard(v, metricCards))
      : false;
  }
  // Legacy `["metric", id]`; MBQL 5 `["metric", {options}, id]`.
  const id = typeof value[1] === "number" ? value[1] : value[2];
  if (value[0] === "metric" && typeof id === "number" && metricCards.has(id)) return true;
  return value.some((v) => usesMetricCard(v, metricCards));
}
