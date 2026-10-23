/** Reads a Metabase instance over its REST API (docs/plans/platforms.md §9). */
import type { DriverContext, RawBundle, SourceConfig } from "@s2ac/core";
import { CoverageCollector, fetchJson, requireSecret } from "@s2ac/platforms-shared";
import {
  type MbCard,
  type MbCompiled,
  type MetabasePayload,
  trimCard,
  trimCards,
  trimCompiled,
  trimDatabases,
  trimMetadata,
  trimSegments,
} from "./api.ts";

export const RAW_FORMAT = "metabase-api";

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

  const count = (type: string) => cards.filter((c) => c.type === type).length;
  log(
    `${segments.length} segment(s); ${cards.length} card(s): ${count("metric")} metric(s), ${count("model")} model(s), ${count("question")} question(s)`,
  );

  // Cards stored as MBQL 5 are read again in legacy form, which the IR mapping understands.
  const mbql5 = cards.filter((c) => isMbql5(c.dataset_query)).length;
  if (mbql5 > 0) log(`re-reading ${mbql5} card(s) stored as MBQL 5 in legacy form`);
  for (const [i, card] of cards.entries()) {
    if (!isMbql5(card.dataset_query)) continue;
    try {
      cards[i] = trimCard(await get(`/api/card/${card.id}?legacy-mbql=true`));
    } catch (error) {
      coverage.httpError(error, { type: "card", name: card.name });
    }
  }

  const metricCards = new Set(cards.filter((c) => c.type === "metric").map((c) => c.id));
  const compiled: Record<string, MbCompiled> = {};
  const toCompile = cards.filter((c) => needsCompile(c, metricCards));
  if (toCompile.length > 0) log(`compiling ${toCompile.length} quer(ies) with /api/dataset/native`);
  for (const card of toCompile) {
    try {
      compiled[card.id] = trimCompiled(
        await fetchJson(ctx.fetch, `${base}/api/dataset/native`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(card.dataset_query),
        }),
      );
    } catch (error) {
      coverage.httpError(error, { type: "card", name: card.name });
    }
  }

  return {
    platform: "metabase",
    source: source.id,
    format: RAW_FORMAT,
    payload: { databases, segments, cards, compiled },
    gaps: coverage.entries(),
  };
}

/** MBQL 5 has `stages`; legacy MBQL has `type: "query" | "native"`. */
export function isMbql5(query: unknown): boolean {
  return typeof query === "object" && query !== null && "stages" in query;
}

/** MBQL metrics and models, and questions that aggregate a metric card, get a compiled query. */
export function needsCompile(card: MbCard, metricCards: ReadonlySet<number>): boolean {
  const query = card.dataset_query as { type?: string; query?: { aggregation?: unknown } };
  if (query?.type !== "query") return false;
  if (card.type === "metric" || card.type === "model") return true;
  return card.type === "question" && usesMetricCard(query.query?.aggregation, metricCards);
}

export function usesMetricCard(value: unknown, metricCards: ReadonlySet<number>): boolean {
  if (!Array.isArray(value)) return false;
  if (value[0] === "metric" && typeof value[1] === "number" && metricCards.has(value[1]))
    return true;
  return value.some((v) => usesMetricCard(v, metricCards));
}
