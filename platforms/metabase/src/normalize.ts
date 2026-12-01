/** Trimmed Metabase responses → the canonical model (docs/plans/platforms.md §9). Pure. */
import {
  type Binding,
  compareCodeUnits as cmp,
  type DataSource,
  type Dataset,
  type DatasetRole,
  type DatasourceKind,
  type Datatype,
  type Field,
  type FieldRef,
  fieldRef,
  irStatus,
  type Metric,
  type MetricExpr,
  type NamedFilter,
  type NativeQuery,
  type NormalizeResult,
  type Predicate,
  type RawBundle,
  type Relationship,
  SCHEMA_VERSION,
  type SemanticModel,
  SlugAllocator,
  stableStringify,
  type VerifiedQuery,
} from "@s2ac/core";
import { CoverageCollector } from "@s2ac/platforms-shared";
import type { MbCard, MbColumn, MbField, MbFieldValues, MbTable, MetabasePayload } from "./api.ts";
import { isMbql5, LEFT_OUT } from "./extract.ts";
import { legacyFromMbql5, Mbql } from "./mbql.ts";

const KINDS: Record<string, DatasourceKind> = {
  postgres: "postgres",
  mysql: "mysql",
  sqlserver: "sqlserver",
  oracle: "oracle",
  snowflake: "snowflake",
  "bigquery-cloud-sdk": "bigquery",
  redshift: "redshift",
  databricks: "databricks",
  sqlite: "sqlite",
  h2: "h2",
  duckdb: "duckdb",
  mongo: "mongodb",
};

const ROLES: Record<string, DatasetRole> = {
  "entity/TransactionTable": "fact",
  "entity/EventTable": "fact",
  "entity/UserTable": "dimension",
  "entity/ProductTable": "dimension",
  "entity/CompanyTable": "dimension",
  "entity/SubscriptionTable": "dimension",
};

const DATATYPES: Record<string, Datatype> = {
  "type/Integer": "integer",
  "type/BigInteger": "integer",
  "type/Float": "decimal",
  "type/Decimal": "decimal",
  "type/Text": "string",
  "type/Boolean": "boolean",
  "type/Date": "date",
  "type/DateTime": "datetime",
  "type/DateTimeWithTZ": "datetime",
  "type/DateTimeWithLocalTZ": "datetime",
  "type/DateTimeWithZoneOffset": "datetime",
  "type/Instant": "datetime",
  "type/Time": "time",
  "type/TimeWithTZ": "time",
  "type/JSON": "json",
  "type/Structured": "json",
  "type/Dictionary": "json",
};

const FORMATS: Record<string, string> = {
  "type/Currency": "currency",
  "type/Percentage": "percent",
};

type Query = {
  type?: string;
  database?: number;
  query?: Record<string, unknown>;
  native?: Record<string, unknown>;
};

/** Longest field value kept as a sample; one longer means the field is free text. */
const MAX_VALUE_LENGTH = 60;

const byName = <T extends { name: string; id: number }>(a: T, b: T) =>
  cmp(a.name, b.name) || a.id - b.id;

export function normalize(raw: RawBundle<MetabasePayload>): NormalizeResult {
  const {
    databases,
    segments,
    cards,
    compiled,
    measures = [],
    glossary = [],
    field_values = {},
  } = raw.payload;
  const coverage = new CoverageCollector("mb");

  // ── Data sources ──
  const sourceIds = new SlugAllocator();
  const dbById = new Map<number, { id: string; engine: string }>();
  // Several databases in one source: one domain per database (docs/plans/context-builder.md §4).
  const dbName = new Map(databases.map((db) => [db.id, db.name]));
  const domainOf = (databaseId: number | null | undefined) => {
    const name = databases.length > 1 ? dbName.get(databaseId ?? -1) : undefined;
    return name === undefined ? {} : { domain: name };
  };
  const datasources: DataSource[] = [...databases].sort(byName).map((db) => {
    const id = sourceIds.allocate(db.name);
    dbById.set(db.id, { id, engine: db.engine });
    return {
      id,
      name: db.name,
      kind: KINDS[db.engine] ?? "unknown",
      ...(db.details?.host ? { host: db.details.host } : {}),
      ...(db.details?.dbname ? { database: db.details.dbname } : {}),
      mode: "direct",
      origin: { key: `database:${db.id}` },
    };
  });

  // ── Tables ──
  const datasetIds = new SlugAllocator();
  const fieldRefs = new Map<number, FieldRef>();
  const tableDataset = new Map<number, string>();
  const tableDatabase = new Map<number, number>();
  const cardDataset = new Map<number, string>();
  const datasets: Dataset[] = [];
  const fks: Array<{ from: string; field: string; target: number }> = [];
  const tables = databases
    .flatMap((db) => db.tables.map((t) => ({ db, t })))
    .sort(
      (a, b) =>
        cmp(a.db.name, b.db.name) ||
        cmp(a.t.schema ?? "", b.t.schema ?? "") ||
        cmp(a.t.name, b.t.name) ||
        a.t.id - b.t.id,
    );
  for (const { db, t } of tables) {
    if (t.visibility_type) {
      coverage.skipped(
        "hidden_table",
        { type: "table", name: t.display_name ?? t.name },
        `hidden in Metabase (${t.visibility_type})`,
      );
      continue;
    }
    const id = datasetIds.allocate(t.name);
    tableDataset.set(t.id, id);
    tableDatabase.set(t.id, db.id);
    const datasource = dbById.get(db.id)?.id as string;
    const tableBinding: Binding = {
      status: "bound",
      datasource,
      ...(t.schema ? { schema: t.schema } : {}),
      table: t.name,
    };
    const fields = tableFields(t, id, tableBinding, fieldRefs, fks, coverage, field_values);
    datasets.push({
      id,
      name: t.display_name ?? t.name,
      ...domainOf(db.id),
      ...(t.description ? { description: t.description } : {}),
      role: ROLES[t.entity_type ?? ""] ?? "unknown",
      primary_key: fields.filter((f) => f.semantic_type === "type/PK").map((f) => f.id),
      unique_keys: [],
      fields,
      hierarchies: [],
      hidden: false,
      binding: tableBinding,
      expressions: [],
      tags: [],
      origin: { key: `table:${t.id}` },
    });
  }

  // ── Model cards (after tables, in the same ID namespace) ──
  const modelColumns = new Map<number, Map<string, FieldRef>>();
  for (const card of cards.filter((c) => c.type === "model").sort(byName)) {
    const id = datasetIds.allocate(card.name);
    cardDataset.set(card.id, id);
    const columns = new Map<string, FieldRef>();
    modelColumns.set(card.id, columns);
    const fieldIds = new SlugAllocator();
    const allocated = new Map(
      [...(card.result_metadata ?? [])]
        .sort((a, b) => cmp(a.name, b.name))
        .map((c) => [c.name, fieldIds.allocate(c.name)]),
    );
    const fields: Field[] = (card.result_metadata ?? []).map((c) => {
      const fid = allocated.get(c.name) as string;
      columns.set(c.name, fieldRef(id, fid));
      if (c.fk_target_field_id) fks.push({ from: id, field: fid, target: c.fk_target_field_id });
      return { ...columnField(c, fid, { status: "unbound" }), origin: { key: `column:${c.name}` } };
    });
    const query = card.dataset_query as Query;
    const datasource = dbById.get(query.database ?? card.database_id ?? -1)?.id;
    const native = nativeQuery(card.database_id, query, compiled[card.id], dbById);
    datasets.push({
      id,
      name: card.name,
      ...domainOf(query.database ?? card.database_id),
      ...(card.description ? { description: card.description } : {}),
      role: "unknown",
      primary_key: fields.filter((f) => f.semantic_type === "type/PK").map((f) => f.id),
      unique_keys: [],
      fields,
      hierarchies: [],
      hidden: false,
      binding: { status: "unbound", ...(datasource ? { datasource } : {}) },
      ...(native ? { native_query: native } : {}),
      expressions:
        query.type === "query" ? [{ dialect: "mbql", expression: mbqlText(query.query) }] : [],
      tags: [],
      ...certification(card),
      origin: { key: `card:${card.id}` },
    });
  }

  const sources = { tables: tableDataset, cards: cardDataset };

  // ── Relationships ──
  const relIds = new SlugAllocator();
  const relationships: Relationship[] = fks
    .flatMap((fk) => {
      const target = fieldRefs.get(fk.target);
      if (target === undefined) return [];
      const [to, toField] = target.split(".") as [string, string];
      return [{ fk, to, toField }];
    })
    .sort((a, b) => cmp(a.fk.from, b.fk.from) || cmp(a.fk.field, b.fk.field))
    .map(({ fk, to, toField }) => ({
      id: relIds.allocate(`${fk.from} ${fk.field}`),
      from: fk.from,
      to,
      from_columns: [fk.field],
      to_columns: [toField],
      cardinality: "many_to_one",
      active: true,
    }));

  // ── Segments, metrics, questions ──
  const metricIds = new SlugAllocator();
  const metricCards = cards.filter((c) => c.type === "metric").sort(byName);
  const metricByCard = new Map(metricCards.map((c) => [c.id, metricIds.allocate(c.name)]));
  // Measures after metric cards, so adding Data Studio never renames an existing metric.
  const measureList = measures.filter((m) => tableDataset.has(m.table_id)).sort(byName);
  const metricByMeasure = new Map(measureList.map((m) => [m.id, metricIds.allocate(m.name)]));
  const segmentPredicates = new Map<number, Predicate>();
  const scope = (sourceCard?: number) =>
    new Mbql({
      field: (id) => fieldRefs.get(id),
      namedField: (name) =>
        sourceCard === undefined ? undefined : modelColumns.get(sourceCard)?.get(name),
      segment: (id) => segmentPredicates.get(id),
      metric: (id) => metricByCard.get(id),
    });

  const filterIds = new SlugAllocator();
  const named_filters: NamedFilter[] = [...segments].sort(byName).flatMap((s) => {
    const dataset = tableDataset.get(s.table_id);
    if (dataset === undefined) return [];
    // 0.65+ stores segments as MBQL 5; read them as legacy MBQL like everything else.
    const definition = (isMbql5(s.definition) ? legacyFromMbql5(s.definition) : s.definition) as
      | { filter?: unknown }
      | undefined;
    const mbql = scope();
    const predicate = mbql.predicate(definition?.filter);
    segmentPredicates.set(s.id, predicate);
    if (mbql.reasons.length > 0) {
      coverage.unmapped(
        "mbql_unmapped",
        { type: "segment", name: s.name },
        mbql.reasons.join("; "),
      );
    }
    return [
      {
        id: filterIds.allocate(s.name),
        name: s.name,
        ...(s.description ? { description: s.description } : {}),
        dataset,
        predicate,
        expressions: [
          { dialect: "mbql" as const, expression: mbqlText(definition?.filter ?? null) },
        ],
        origin: { key: `segment:${s.id}` },
      },
    ];
  });

  const metrics: Metric[] = metricCards.map((card) => {
    const query = card.dataset_query as Query;
    const result = (card.result_metadata ?? []).at(-1);
    const base = {
      id: metricByCard.get(card.id) as string,
      name: card.name,
      ...domainOf(query.database ?? card.database_id),
      ...(card.description ? { description: card.description } : {}),
      ...(result?.base_type && DATATYPES[result.base_type]
        ? { datatype: DATATYPES[result.base_type] }
        : {}),
      ...(result?.semantic_type && FORMATS[result.semantic_type]
        ? { format: FORMATS[result.semantic_type] }
        : {}),
      hidden: false,
      null_semantics: "sql" as const,
      variants: [],
      tags: [],
      ...(card.view_count != null ? { usage: { views: card.view_count } } : {}),
      ...certification(card),
      origin: { key: `card:${card.id}` },
    };
    const object = { type: "metric", id: base.id, name: card.name };
    const native = nativeQuery(card.database_id, query, compiled[card.id], dbById);
    if (query.type === "native") {
      const language = native?.language === "mongodb" ? "MongoDB" : "SQL";
      coverage.note(
        "native_metric",
        object,
        `a native ${language} metric: kept as its query, with no IR`,
      );
      return {
        ...base,
        ...(native ? { native_query: native } : {}),
        expressions: native
          ? [
              {
                dialect: native.language === "mongodb" ? "mongodb" : "sql",
                expression: native.text,
              },
            ]
          : [],
        ir: {
          op: "opaque",
          reason: `native ${language} metric; Metabase stores no structured definition`,
        },
      } satisfies Metric;
    }
    const source = sourceOf(query.query, sources);
    let ir: MetricExpr;
    if (query.type !== "query" || query.query === undefined || source === undefined) {
      coverage.unmapped(
        "mbql5",
        object,
        "no legacy MBQL could be read; the metric keeps only its query",
      );
      ir = { op: "opaque", reason: "the query couldn't be read as legacy MBQL" };
    } else {
      const mbql = scope(source.card);
      ir = mbql.metric(query.query, source.dataset);
      if (irStatus(ir) !== "complete")
        coverage.unmapped("mbql_unmapped", object, unmappedReason(mbql));
    }
    return {
      ...base,
      ...(source ? { dataset: source.dataset } : {}),
      ...(native ? { native_query: native } : {}),
      expressions: query.query ? [{ dialect: "mbql", expression: mbqlText(query.query) }] : [],
      ir,
    } satisfies Metric;
  });

  for (const measure of measureList) {
    const id = metricByMeasure.get(measure.id) as string;
    const dataset = tableDataset.get(measure.table_id) as string;
    const object = { type: "metric", id, name: measure.name };
    const legacy = legacyFromMbql5(measure.definition);
    let ir: MetricExpr;
    if (legacy === undefined) {
      coverage.unmapped(
        "mbql5",
        object,
        "a measure that isn't one stage on a table; kept as its query",
      );
      ir = { op: "opaque", reason: "the measure's MBQL 5 definition couldn't be read" };
    } else {
      const mbql = scope();
      ir = mbql.metric(legacy, dataset);
      if (irStatus(ir) !== "complete")
        coverage.unmapped("mbql_unmapped", object, unmappedReason(mbql));
    }
    const native = nativeQuery(
      tableDatabase.get(measure.table_id),
      { type: "query" },
      compiled[`measure-${measure.id}`],
      dbById,
    );
    metrics.push({
      id,
      name: measure.name,
      ...domainOf(tableDatabase.get(measure.table_id)),
      ...(measure.description ? { description: measure.description } : {}),
      dataset,
      hidden: false,
      null_semantics: "sql",
      variants: [],
      tags: [],
      ...(native ? { native_query: native } : {}),
      // The legacy form when there is one: shorter, and free of per-instance `lib/uuid`s.
      expressions: [{ dialect: "mbql", expression: mbqlText(legacy ?? measure.definition) }],
      ir,
      origin: { key: `measure:${measure.id}` },
    });
  }
  metrics.sort((a, b) => cmp(a.name, b.name) || cmp(a.id, b.id));

  const queryIds = new SlugAllocator();
  let skippedQuestions = 0;
  const verified_queries: VerifiedQuery[] = cards
    .filter((c) => c.type === "question")
    .sort(byName)
    .flatMap((card) => {
      const query = card.dataset_query as Query;
      const used = query.type === "query" && query.query ? scope().metricsUsed(query.query) : [];
      if (used.length === 0) {
        skippedQuestions++;
        return [];
      }
      const mbql = scope(sourceOf(query.query, sources)?.card);
      const breakout = (query.query?.["breakout"] as unknown[] | undefined) ?? [];
      const native = nativeQuery(card.database_id, query, compiled[card.id], dbById);
      return [
        {
          id: queryIds.allocate(card.name),
          question: card.name,
          metrics: used,
          dimensions: breakout.flatMap((b) => mbql.fieldRef(b) ?? []),
          ...(native ? { native_query: native } : {}),
          source: "metabase_question",
          origin: { key: `card:${card.id}` },
        },
      ];
    });
  if (skippedQuestions > 0) {
    coverage.note(
      "questions_skipped",
      { type: "card", name: "saved questions" },
      `${skippedQuestions} saved question(s) don't aggregate a metric and were left out`,
    );
  }

  const only = databases.length === 1 ? databases[0] : undefined;
  const model: SemanticModel = {
    schema_version: SCHEMA_VERSION,
    id: raw.source,
    platform: "metabase",
    name: only?.name ?? "Metabase",
    ...(only?.description ? { description: only.description } : {}),
    datasources,
    datasets,
    relationships,
    metrics,
    named_filters,
    parameters: [],
    calculation_groups: [],
    verified_queries,
    security: { roles: [] },
    ...(glossary.length > 0
      ? {
          glossary: [...glossary]
            .sort((a, b) => cmp(a.term, b.term) || a.id - b.id)
            .map((g) => ({
              term: g.term,
              definition: g.definition ?? "",
              synonyms: [],
              origin: { key: `glossary:${g.id}` },
            })),
        }
      : {}),
    custom_extensions: [],
  };
  return { model, report: coverage.report(model) };
}

function tableFields(
  t: MbTable,
  dataset: string,
  binding: Binding,
  fieldRefs: Map<number, FieldRef>,
  fks: Array<{ from: string; field: string; target: number }>,
  coverage: CoverageCollector,
  values: Record<string, MbFieldValues>,
): Field[] {
  const kept: MbField[] = [];
  for (const f of t.fields) {
    if (LEFT_OUT.has(f.visibility_type ?? "")) {
      coverage.skipped(
        "sensitive_field",
        { type: "field", name: `${t.name}.${f.name}` },
        `left out: ${f.visibility_type} in Metabase`,
      );
    } else kept.push(f);
  }
  const ids = new SlugAllocator();
  const allocated = new Map([...kept].sort(byName).map((f) => [f.id, ids.allocate(f.name)]));
  return [...kept]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id)
    .map((f) => {
      const id = allocated.get(f.id) as string;
      fieldRefs.set(f.id, fieldRef(dataset, id));
      if (f.fk_target_field_id)
        fks.push({ from: dataset, field: id, target: f.fk_target_field_id });
      let fv = values[f.id];
      // Metabase marks low-cardinality free text (review bodies, notes) as a list field too. Such
      // values aren't categories an agent filters on, and 20 paragraphs blow the entity budget.
      if (fv?.values.some((v) => v.length > MAX_VALUE_LENGTH)) {
        coverage.note(
          "values_free_text",
          { type: "field", name: `${t.name}.${f.name}` },
          `values longer than ${MAX_VALUE_LENGTH} characters look like free text; left out`,
        );
        fv = undefined;
      }
      if (fv?.more) {
        coverage.note(
          "values_capped",
          { type: "field", name: `${t.name}.${f.name}` },
          `more than ${fv.values.length} distinct values; the first ${fv.values.length} are kept`,
        );
      }
      return {
        ...columnField(f, id, { ...binding, column: f.name }),
        hidden: f.visibility_type === "details-only",
        ...(fv && fv.values.length > 0 ? { sample_values: fv.values } : {}),
        origin: { key: `field:${f.id}` },
      };
    });
}

function columnField(c: MbColumn | MbField, id: string, binding: Binding): Field {
  const datatype = DATATYPES[c.base_type ?? ""] ?? "unknown";
  return {
    id,
    name: c.display_name ?? c.name,
    ...(c.description ? { description: c.description } : {}),
    kind: "column",
    datatype,
    ...(datatype === "date" || datatype === "datetime" ? { dimension: { is_time: true } } : {}),
    ...(c.semantic_type ? { semantic_type: c.semantic_type } : {}),
    expressions: [],
    hidden: false,
    binding,
  };
}

/** The query's source dataset: a table, or a model card (`card__<id>`). */
function sourceOf(
  query: Record<string, unknown> | undefined,
  datasets: { tables: Map<number, string>; cards: Map<number, string> },
): { dataset: string; card?: number } | undefined {
  const source = query?.["source-table"];
  if (typeof source === "number") {
    const dataset = datasets.tables.get(source);
    return dataset === undefined ? undefined : { dataset };
  }
  const card = typeof source === "string" ? /^card__(\d+)$/.exec(source)?.[1] : undefined;
  if (card === undefined) return undefined;
  const dataset = datasets.cards.get(Number(card));
  return dataset === undefined ? undefined : { dataset, card: Number(card) };
}

/** A native card's own query (`source`), or an MBQL card's compiled one (`bi_compiled`). */
function nativeQuery(
  databaseId: number | null | undefined,
  query: Query,
  compiled: { query: unknown; collection?: string } | undefined,
  dbById: Map<number, { engine: string }>,
): NativeQuery | undefined {
  const engine = dbById.get(query.database ?? databaseId ?? -1)?.engine ?? "";
  const language = engine === "mongo" ? "mongodb" : "sql";
  const from =
    query.type === "native"
      ? {
          text: query.native?.["query"],
          collection: query.native?.["collection"],
          origin: "source" as const,
        }
      : compiled && {
          text: compiled.query,
          collection: compiled.collection,
          origin: "bi_compiled" as const,
        };
  if (from === undefined || from.text === undefined) return undefined;
  const text = typeof from.text === "string" ? from.text : JSON.stringify(from.text);
  return {
    language,
    ...(language === "sql" && engine ? { dialect: engine } : {}),
    text,
    origin: from.origin,
    ...(typeof from.collection === "string" ? { collection: from.collection } : {}),
  };
}

/** Pro/Enterprise trust signals: an official collection or a current `verified` review. */
function certification(card: MbCard): { certification?: { status: "certified" } } {
  const official = card.collection?.authority_level === "official";
  const verified = (card.moderation_reviews ?? []).some(
    (r) => r.most_recent && r.status === "verified",
  );
  return official || verified ? { certification: { status: "certified" } } : {};
}

/** MBQL as one-line JSON with sorted keys, so the text doesn't depend on the API's key order. */
function mbqlText(value: unknown): string {
  return JSON.stringify(JSON.parse(stableStringify(value)));
}

/** Why a tree is opaque; an inlined segment or metric can be opaque without a reason of its own. */
function unmappedReason(mbql: Mbql): string {
  return mbql.reasons.length > 0
    ? mbql.reasons.join("; ")
    : "uses a segment or metric that isn't fully mapped";
}
