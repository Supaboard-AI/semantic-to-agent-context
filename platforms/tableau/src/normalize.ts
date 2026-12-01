/**
 * Tableau XML → canonical model (docs/plans/platforms.md §11). Pure: a function of the raw
 * bundle. Published data sources (`.tds`) come first; a workbook's reference to one adds its
 * workbook-local calculations to it, and a workbook's own copy of one is dropped as a duplicate.
 */
import {
  type Binding,
  compareCodeUnits,
  type DataSource,
  type Dataset,
  type DatasetRole,
  type Datatype,
  type Field,
  type FieldRef,
  fieldRef,
  type Hierarchy,
  irStatus,
  type Metric,
  type NormalizeResult,
  type Parameter,
  type Predicate,
  type RawBundle,
  type Relationship,
  type Role,
  type RowFilter,
  SCHEMA_VERSION,
  type SemanticModel,
  SlugAllocator,
  type ValueNode,
} from "@s2ac/core";
import { CoverageCollector } from "@s2ac/platforms-shared";
import type { CalcExpr } from "./calc/ast.ts";
import { parseCalc } from "./calc/parser.ts";
import {
  type CalcScope,
  CalcToIr,
  firstDataset,
  type Resolved,
  USER_FUNCTIONS,
} from "./calc/to-ir.ts";
import {
  type RawColumn,
  type RawDatasource,
  type RawObject,
  type RawRecord,
  readDatasource,
  relationTables,
  unbracket,
} from "./datasource.ts";
import type { CatalogDatasource, TableauDocument, TableauPayload } from "./payload.ts";
import { childOf, childrenOf, parseXml, resolveFeatureFlags, type XmlElement } from "./xml.ts";

const DATATYPES: Record<string, Datatype> = {
  string: "string",
  integer: "integer",
  real: "decimal",
  boolean: "boolean",
  date: "date",
  datetime: "datetime",
};

const KINDS: Record<string, DataSource["kind"]> = {
  postgres: "postgres",
  mysql: "mysql",
  sqlserver: "sqlserver",
  oracle: "oracle",
  snowflake: "snowflake",
  bigquery: "bigquery",
  redshift: "redshift",
  databricks: "databricks",
  sqlite: "sqlite",
  "excel-direct": "file",
  excel: "file",
  textscan: "file",
  hyper: "file",
};

const SQL_DIALECTS: Partial<Record<DataSource["kind"], string>> = {
  sqlserver: "tsql",
  postgres: "postgres",
  mysql: "mysql",
  oracle: "oracle",
  snowflake: "snowflake",
  bigquery: "bigquery",
  redshift: "redshift",
  databricks: "databricks",
};

// ── Units: the data sources the model is built from ────────────────────────────────────────

/** One Tableau data source that becomes part of the model. */
export interface Unit {
  /** The published name, or an embedded data source's caption. */
  name: string;
  ds: RawDatasource;
  doc: TableauDocument;
  /** Calculations workbooks add on top of a published data source. */
  extra: RawColumn[];
  /** The workbook each extra calculation came from. */
  extraPaths: Map<RawColumn, string>;
  /** A reference to a published data source that was not in the input. */
  missing: boolean;
}

export interface Units {
  units: Unit[];
  /** Parameters defined in workbooks (`[Parameters].[…]`). */
  parameters: RawColumn[];
  /** `<document path>#<data source internal name>` → the unit it resolves to. */
  byReference: Map<string, Unit>;
  /** Parsed workbook roots, by document path. */
  workbooks: Map<string, XmlElement>;
}

/** Reads every document and decides which data sources are models, references or duplicates. */
export function buildUnits(payload: TableauPayload, coverage?: CoverageCollector): Units {
  const units: Unit[] = [];
  const parameters: RawColumn[] = [];
  const byReference = new Map<string, Unit>();
  const workbooks = new Map<string, XmlElement>();
  const docs = [...payload.documents].sort(
    (a, b) => compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.path, b.path),
  );
  // `tds` sorts before `twb`, so published data sources are known before workbooks refer to them.
  const fingerprints = new Map<string, Unit>();
  for (const doc of docs) {
    const root = resolveFeatureFlags(parseXml(doc.xml));
    if (doc.kind === "tds") {
      if (root.name !== "datasource") continue;
      const unit: Unit = {
        name: doc.name,
        ds: readDatasource(root, doc.name),
        doc,
        extra: [],
        extraPaths: new Map(),
        missing: false,
      };
      units.push(unit);
      fingerprints.set(fingerprint(unit.ds), unit);
      continue;
    }
    workbooks.set(doc.path, root);
    for (const el of childrenOf(childOf(root, "datasources"), "datasource")) {
      const ds = readDatasource(el, el.attrs["name"] ?? "");
      if (ds.name === "Parameters") {
        for (const c of ds.columns) if (c.parameter !== undefined) parameters.push(c);
        continue;
      }
      const ref = `${doc.path}#${ds.name}`;
      if (ds.connectionClass === "sqlproxy") {
        const keys = [ds.caption, ds.repositoryId].filter((k) => k !== undefined).map(lower);
        const target = units.find(
          (u) =>
            !u.missing &&
            u.doc.kind === "tds" &&
            [u.name, u.ds.caption, u.ds.repositoryId ?? ""].some((k) => keys.includes(lower(k))),
        );
        if (target !== undefined) {
          mergeCalcs(target, ds, doc.path);
          byReference.set(ref, target);
          continue;
        }
        const unit: Unit = {
          name: ds.caption,
          ds,
          doc,
          extra: [],
          extraPaths: new Map(),
          missing: true,
        };
        units.push(unit);
        byReference.set(ref, unit);
        continue;
      }
      const fp = fingerprint(ds);
      const twin = fingerprints.get(fp);
      if (twin !== undefined) {
        coverage?.skipped(
          "duplicate_datasource",
          { type: "datasource", name: `${doc.path}: ${ds.caption}` },
          `an embedded copy of "${twin.name}" (same connection and tables); its own calculations are added to it`,
        );
        mergeCalcs(twin, ds, doc.path);
        byReference.set(ref, twin);
        continue;
      }
      const unit: Unit = {
        name: ds.caption,
        ds,
        doc,
        extra: [],
        extraPaths: new Map(),
        missing: false,
      };
      units.push(unit);
      fingerprints.set(fp, unit);
      byReference.set(ref, unit);
    }
  }
  units.sort(
    (a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.doc.path, b.doc.path),
  );
  return { units, parameters, byReference, workbooks };
}

/** Adds a workbook's own calculations to the data source it uses. */
function mergeCalcs(target: Unit, ds: RawDatasource, path: string): void {
  const known = new Set([...target.ds.columns, ...target.extra].map((c) => lower(c.name)));
  for (const c of ds.columns) {
    if (c.formula === undefined || c.parameter !== undefined || known.has(lower(c.name))) continue;
    target.extra.push(c);
    target.extraPaths.set(c, path);
    known.add(lower(c.name));
  }
}

/** Same connections and the same tables (or SQL): the same data source. */
function fingerprint(ds: RawDatasource): string {
  const relations =
    ds.objects.length > 0 ? ds.objects.map((o) => o.relation) : ds.legacy ? [ds.legacy] : [];
  const parts = relations.flatMap(relationTables).map((r) => {
    const c = ds.connections[r.connection ?? ""] ?? ds.connections[""];
    const at = `${c?.class ?? ""}|${c?.server ?? ""}|${c?.dbname ?? ""}`;
    return r.type === "table" ? `${at}|${r.schema ?? ""}.${r.table}` : `${at}|sql:${r.sql}`;
  });
  return JSON.stringify(parts.sort(compareCodeUnits));
}

// ── Normalize ───────────────────────────────────────────────────────────────────────────────

interface Calc {
  column: RawColumn;
  unit: UnitState;
  parsed?: CalcExpr;
  error?: string;
  /** Set once classified. */
  aggregate?: boolean;
  /** Metric ID, or the row-level field's reference. */
  metric?: string;
  field?: FieldRef;
  home?: DatasetState;
}

interface DatasetState {
  dataset: Dataset;
  object: RawObject;
  fieldIds: SlugAllocator;
}

interface UnitState {
  unit: Unit;
  datasets: DatasetState[];
  /** Lowercase local name or caption → column field. */
  fields: Map<string, FieldRef>;
  calcs: Map<string, Calc>;
  params: Map<string, string>;
  captions: Map<string, string>;
}

export function normalize(raw: RawBundle<TableauPayload>): NormalizeResult {
  const coverage = new CoverageCollector("tab");
  const { units, parameters: workbookParams } = buildUnits(raw.payload, coverage);
  const catalog = new Map((raw.payload.catalog ?? []).map((c) => [lower(c.name), c]));
  const useDomains = units.length > 1;

  // ── Data sources ──
  const datasources = new Map<string, DataSource>();
  const sourceFor = (unit: Unit, connection: string | undefined): DataSource | undefined => {
    const c = unit.ds.connections[connection ?? ""] ?? unit.ds.connections[""];
    if (c === undefined || c.class === "sqlproxy") return undefined;
    const kind = KINDS[c.class] ?? "unknown";
    const key = `${c.class}|${c.server ?? ""}|${c.dbname ?? ""}`;
    let ds = datasources.get(key);
    if (ds === undefined) {
      const name = [c.server, c.dbname].filter((x) => x !== undefined).join("/") || c.class;
      ds = {
        id: "",
        name,
        kind,
        mode: unit.ds.extract ? "extract" : "live",
        origin: { key: c.class },
      };
      if (c.server !== undefined) ds.host = c.server;
      if (c.dbname !== undefined) ds.database = c.dbname;
      datasources.set(key, ds);
    } else if (unit.ds.extract) ds.mode = "extract";
    return ds;
  };
  const pendingBindings: Array<{ binding: Binding; source: DataSource }> = [];

  // ── Parameters ──
  const paramIds = new SlugAllocator();
  const parameters: Parameter[] = [];
  const allParams = [
    ...workbookParams.map((column) => ({ column, unit: undefined as Unit | undefined })),
    ...units.flatMap((unit) =>
      unit.ds.columns.filter((c) => c.parameter !== undefined).map((column) => ({ column, unit })),
    ),
  ].sort((a, b) => compareCodeUnits(label(a.column), label(b.column)));
  const globalParams = new Map<string, string>();
  const paramsByUnit = new Map<Unit, Map<string, string>>();
  for (const { column, unit } of allParams) {
    const id = paramIds.allocate(label(column));
    const map = unit === undefined ? globalParams : getOrSet(paramsByUnit, unit, () => new Map());
    map.set(lower(column.name), id);
    map.set(lower(label(column)), id);
    parameters.push(parameter(column, id, unit));
  }

  // ── Datasets and column fields ──
  const datasetIds = new SlugAllocator();
  const states: UnitState[] = [];
  for (const unit of units) {
    const state: UnitState = {
      unit,
      datasets: [],
      fields: new Map(),
      calcs: new Map(),
      params: paramsByUnit.get(unit) ?? new Map(),
      captions: new Map(),
    };
    states.push(state);
    const columns = new Map(unit.ds.columns.map((c) => [lower(c.name), c]));
    for (const c of [...unit.ds.columns, ...unit.extra])
      state.captions.set(lower(c.name), label(c));
    for (const c of allParams) state.captions.set(lower(c.column.name), label(c.column));

    const objects: RawObject[] =
      unit.ds.objects.length > 0
        ? unit.ds.objects
        : [
            {
              id: "",
              caption: unit.ds.caption,
              relation: unit.ds.legacy ?? { type: "other", name: "", raw: "" },
            },
          ];
    // Which object each column record belongs to.
    const recordsByObject = new Map<string, RawRecord[]>();
    for (const r of unit.ds.records) {
      const object =
        objects.find((o) => r.objectId !== undefined && o.id === r.objectId) ??
        objects.find((o) =>
          relationTables(o.relation).some((t) => r.parent !== undefined && t.name === r.parent),
        ) ??
        (objects.length === 1 ? objects[0] : undefined);
      if (object !== undefined) getOrSet(recordsByObject, object.id, () => []).push(r);
    }

    for (const object of [...objects].sort((a, b) => compareCodeUnits(a.caption, b.caption))) {
      const tables = relationTables(object.relation);
      const first = tables[0];
      const fieldIds = new SlugAllocator();
      let binding: Binding = { status: "bi_only" };
      const dataset: Dataset = {
        id: datasetIds.allocate(object.caption),
        name: object.caption,
        role: "unknown",
        primary_key: [],
        unique_keys: [],
        fields: [],
        hierarchies: [],
        hidden: false,
        binding,
        expressions: [],
        tags: [],
        origin: { key: `table:${unit.name}/${object.id || object.caption}`, path: unit.doc.path },
      };
      if (useDomains) dataset.domain = unit.name;
      const objectName = { type: "table", id: dataset.id, name: `${unit.name}: ${object.caption}` };
      if (unit.missing) {
        coverage.blocker(
          "published_missing",
          objectName,
          "the published data source behind this workbook was not read, so its tables are unknown",
        );
      } else if (first !== undefined) {
        const source = sourceFor(unit, first.connection);
        if (first.type === "table") {
          binding = { status: "bound" };
          if (first.schema !== undefined) binding.schema = first.schema;
          binding.table = first.table;
        } else {
          binding = { status: "unbound" };
          dataset.native_query = { language: "sql", text: first.sql, origin: "source" };
          const dialect = source === undefined ? undefined : SQL_DIALECTS[source.kind];
          if (dialect !== undefined) dataset.native_query.dialect = dialect;
          dataset.expressions.push({ dialect: "sql", expression: first.sql });
        }
        if (source !== undefined) {
          const c = unit.ds.connections[first.connection ?? ""] ?? unit.ds.connections[""];
          if (c?.dbname !== undefined) binding.database = c.dbname;
          pendingBindings.push({ binding, source });
          if (source.kind === "file") {
            coverage.blocker(
              "file_source",
              objectName,
              `read from a ${unit.ds.connections[first.connection ?? ""]?.class ?? "file"} file; there is no warehouse table to query`,
            );
          }
        }
        if (object.relation.type === "join" || object.relation.type === "union") {
          coverage.partial(
            "physical_join",
            objectName,
            `a Tableau ${object.relation.type} of ${tables.map((t) => (t.type === "table" ? t.table : t.name)).join(", ")}${object.relation.clauses.length > 0 ? ` on ${object.relation.clauses.join(" and ")}` : ""}; bound to ${first.type === "table" ? first.table : first.name}, the first table`,
          );
        }
      }
      dataset.binding = binding;
      const datasetState: DatasetState = { dataset, object, fieldIds };
      state.datasets.push(datasetState);

      // Column fields: metadata records, or (for a missing published source) the copied columns.
      const fieldColumns: Array<{
        local: string;
        remote?: string;
        parent?: string;
        type?: string;
      }> = unit.missing
        ? unit.ds.columns
            .filter((c) => c.formula === undefined && c.parameter === undefined)
            .map((c) => ({ local: c.name }))
        : (recordsByObject.get(object.id) ?? []);
      for (const r of fieldColumns) {
        const meta = columns.get(lower(r.local));
        const name = meta?.caption ?? r.local;
        const id = fieldIds.allocate(name);
        const datatype = DATATYPES[meta?.datatype ?? r.type ?? ""] ?? "unknown";
        const f: Field = {
          id,
          name,
          kind: "column",
          datatype,
          expressions: [],
          hidden: meta?.hidden ?? false,
          binding: columnBinding(binding, r, tables),
          origin: { key: `field:${unit.name}/${r.local}` },
        };
        if (datatype === "date" || datatype === "datetime") f.dimension = { is_time: true };
        if (meta?.description !== undefined) f.description = meta.description;
        if (meta?.format !== undefined) f.format = meta.format;
        const folder = unit.ds.folders[r.local];
        if (folder !== undefined) f.display_folder = folder;
        dataset.fields.push(f);
        const ref = fieldRef(dataset.id, id);
        state.fields.set(lower(r.local), ref);
        if (!state.fields.has(lower(name))) state.fields.set(lower(name), ref);
      }
    }
    if (unit.ds.extract && !unit.missing) {
      coverage.blocker(
        "extract_mode",
        { type: "datasource", name: unit.name },
        "an extract: Tableau holds a copy of this data, so its numbers can differ from the source until the next refresh",
      );
    }

    // Calculations (formulas only; groups and bins are left out).
    for (const c of [...unit.ds.columns, ...unit.extra]) {
      if (c.parameter !== undefined || c.calcClass === undefined) continue;
      if (c.auto !== undefined) {
        coverage.skipped(
          "noise_field",
          { type: "field", name: `${unit.name}: ${label(c)}` },
          "generated by Tableau",
        );
        continue;
      }
      if (c.calcClass !== "tableau" || c.formula === undefined) {
        coverage.note(
          "group_field",
          { type: "field", name: `${unit.name}: ${label(c)}` },
          `a Tableau ${c.calcClass || "group"} field; groups, sets and bins are left out`,
        );
        continue;
      }
      const calc: Calc = { column: c, unit: state };
      const parsed = parseCalc(c.formula);
      if (parsed.ok) calc.parsed = parsed.value;
      else calc.error = `${parsed.error.message} at ${parsed.error.line}:${parsed.error.column}`;
      state.calcs.set(lower(c.name), calc);
    }
  }

  // ── Classify calculations (aggregate → metric, otherwise a row-level field) ──
  const resolveIn =
    (state: UnitState, mode: "classify" | "final"): CalcScope["resolve"] =>
    (name, scope) => {
      const key = lower(name);
      if (scope !== undefined && lower(scope) === "parameters") {
        const p = globalParams.get(key) ?? state.params.get(key);
        return p === undefined ? undefined : { kind: "parameter", id: p };
      }
      const calc =
        state.calcs.get(key) ??
        [...state.calcs.values()].find((c) => lower(label(c.column)) === key);
      if (calc !== undefined) {
        if (mode === "classify")
          return classify(calc) ? { kind: "metric", id: "" } : { kind: "field", ref: "x.x" };
        if (calc.metric !== undefined) return { kind: "metric", id: calc.metric };
        if (calc.field !== undefined) return { kind: "field", ref: calc.field };
        return undefined;
      }
      const field = state.fields.get(key);
      if (field !== undefined) return { kind: "field", ref: field };
      const p = state.params.get(key) ?? globalParams.get(key);
      return p === undefined ? undefined : ({ kind: "parameter", id: p } satisfies Resolved);
    };
  const classifying = new Set<Calc>();
  const classify = (calc: Calc): boolean => {
    if (calc.aggregate !== undefined) return calc.aggregate;
    if (calc.parsed === undefined) {
      calc.aggregate = calc.column.role === "measure";
      return calc.aggregate;
    }
    if (classifying.has(calc)) return calc.column.role === "measure";
    classifying.add(calc);
    const result = new CalcToIr({ resolve: resolveIn(calc.unit, "classify") }).isAggregate(
      calc.parsed,
    );
    classifying.delete(calc);
    calc.aggregate = result;
    return result;
  };
  const allCalcs = states.flatMap((s) => [...s.calcs.values()]);
  for (const calc of allCalcs) classify(calc);

  // Home dataset: where most of the fields it uses live.
  const homing = new Set<Calc>();
  const homeOf = (calc: Calc): DatasetState | undefined => {
    if (calc.home !== undefined || homing.has(calc)) return calc.home;
    homing.add(calc);
    const counts = new Map<DatasetState, number>();
    for (const ref of refsOf(calc.parsed)) {
      const key = lower(ref);
      const other = calc.unit.calcs.get(key);
      const field = calc.unit.fields.get(key);
      const ds =
        other !== undefined
          ? homeOf(other)
          : field !== undefined
            ? calc.unit.datasets.find((d) => field.startsWith(`${d.dataset.id}.`))
            : undefined;
      if (ds !== undefined) counts.set(ds, (counts.get(ds) ?? 0) + 1);
    }
    homing.delete(calc);
    let best: DatasetState | undefined;
    for (const [ds, n] of counts) if (best === undefined || n > (counts.get(best) ?? 0)) best = ds;
    // A row-level calculation needs a dataset to live in; a metric over no field has none.
    const home = best ?? (calc.aggregate ? undefined : calc.unit.datasets[0]);
    if (home !== undefined) calc.home = home;
    return home;
  };
  for (const calc of allCalcs) homeOf(calc);

  // IDs: metrics across the model by name; row-level calcs after their dataset's columns.
  const metricIds = new SlugAllocator();
  const sortedCalcs = [...allCalcs].sort(
    (a, b) =>
      compareCodeUnits(label(a.column), label(b.column)) ||
      compareCodeUnits(a.unit.unit.name, b.unit.unit.name),
  );
  for (const calc of sortedCalcs) {
    if (calc.aggregate) calc.metric = metricIds.allocate(label(calc.column));
    else if (calc.home !== undefined) {
      calc.field = fieldRef(calc.home.dataset.id, calc.home.fieldIds.allocate(label(calc.column)));
    }
  }

  // ── Calculations → metrics and calculated fields ──
  const metrics: Metric[] = [];
  for (const calc of sortedCalcs) {
    const state = calc.unit;
    const c = calc.column;
    const name = label(c);
    const expression = rewriteNames(c.formula ?? "", state.captions);
    const mapper = new CalcToIr({ resolve: resolveIn(state, "final") });
    const object = {
      type: calc.aggregate ? "metric" : "field",
      name: `${state.unit.name}: ${name}`,
    };
    if (calc.error !== undefined) {
      coverage.unmapped("calc_parse_error", object, calc.error);
    }
    const datatype = DATATYPES[c.datatype ?? ""];
    if (calc.aggregate && calc.metric !== undefined) {
      const ir =
        calc.parsed === undefined
          ? { op: "opaque" as const, reason: `the formula did not parse: ${calc.error}` }
          : mapper.metric(calc.parsed);
      if (calc.parsed !== undefined && irStatus(ir) !== "complete") {
        coverage.unmapped(
          "calc_unmapped",
          { ...object, id: calc.metric },
          [...new Set(mapper.reasons)].join("; "),
        );
      }
      const metric: Metric = {
        id: calc.metric,
        name,
        hidden: c.hidden,
        expressions: [{ dialect: "tableau", expression }],
        ir,
        null_semantics: "sql",
        variants: [],
        tags: [],
        origin: {
          key: `calc:${state.unit.name}/${c.name}`,
          path: state.unit.extraPaths.get(c) ?? state.unit.doc.path,
        },
      };
      if (calc.home !== undefined) metric.dataset = calc.home.dataset.id;
      if (useDomains) metric.domain = state.unit.name;
      if (datatype !== undefined) metric.datatype = datatype;
      if (c.description !== undefined) metric.description = c.description;
      if (c.format !== undefined) metric.format = c.format;
      const folder = state.unit.ds.folders[c.name];
      if (folder !== undefined) metric.display_folder = folder;
      metrics.push(metric);
    } else if (calc.field !== undefined && calc.home !== undefined) {
      const ir =
        calc.parsed === undefined
          ? { op: "opaque" as const, reason: `the formula did not parse: ${calc.error}` }
          : mapper.row(calc.parsed);
      if (mapper.reasons.length > 0) {
        coverage.unmapped(
          "calc_unmapped",
          { ...object, id: calc.field },
          [...new Set(mapper.reasons)].join("; "),
        );
      }
      const f: Field = {
        id: calc.field.slice(calc.home.dataset.id.length + 1),
        name,
        kind: "calculated",
        datatype: datatype ?? "unknown",
        expressions: [{ dialect: "tableau", expression }],
        ir,
        hidden: c.hidden,
        binding: { status: "bi_only" },
        origin: { key: `calc:${state.unit.name}/${c.name}` },
      };
      if (datatype === "date" || datatype === "datetime") f.dimension = { is_time: true };
      if (c.description !== undefined) f.description = c.description;
      if (c.format !== undefined) f.format = c.format;
      const folder = state.unit.ds.folders[c.name];
      if (folder !== undefined) f.display_folder = folder;
      calc.home.dataset.fields.push(f);
    }
  }
  metrics.sort((a, b) => compareCodeUnits(a.id, b.id));

  // ── Data source IDs, in name order ──
  const sourceIds = new SlugAllocator();
  for (const ds of [...datasources.values()].sort(
    (a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.kind, b.kind),
  )) {
    ds.id = sourceIds.allocate(ds.name);
  }
  for (const { binding, source } of pendingBindings) binding.datasource = source.id;
  for (const s of states) {
    for (const d of s.datasets) {
      for (const f of d.dataset.fields)
        if (f.kind === "column" && d.dataset.binding.datasource !== undefined) {
          f.binding = { ...f.binding };
          if (f.binding.status === "bound" || f.binding.status === "unbound")
            f.binding.datasource = d.dataset.binding.datasource;
        }
    }
  }

  // ── Relationships ──
  const relIds = new SlugAllocator();
  const relationships: Relationship[] = [];
  const fromSets = new Set<string>();
  const toSets = new Set<string>();
  for (const s of states) {
    const byObject = new Map(s.datasets.map((d) => [d.object.id, d.dataset]));
    for (const r of s.unit.ds.relationships) {
      const a = byObject.get(r.first);
      const b = byObject.get(r.second);
      const pairs = r.pairs.map(
        ([x, y]) => [s.fields.get(lower(x)), s.fields.get(lower(y))] as const,
      );
      if (
        a === undefined ||
        b === undefined ||
        pairs.length === 0 ||
        pairs.some(([x, y]) => x === undefined || y === undefined)
      ) {
        coverage.unmapped(
          "relationship_unresolved",
          { type: "relationship", name: `${s.unit.name}: ${r.first} – ${r.second}` },
          "a table or column of this relationship was not found",
        );
        continue;
      }
      let from = a;
      let to = b;
      let cols = pairs.map(([x, y]) => [x as FieldRef, y as FieldRef] as const);
      let cardinality: Relationship["cardinality"] = "unknown";
      if (r.firstUnique && r.secondUnique) cardinality = "one_to_one";
      else if (r.secondUnique) cardinality = "many_to_one";
      else if (r.firstUnique) {
        cardinality = "many_to_one";
        [from, to] = [b, a];
        cols = cols.map(([x, y]) => [y, x] as const);
      }
      if (cardinality === "many_to_one") {
        fromSets.add(from.id);
        toSets.add(to.id);
      }
      const fieldOf = (ref: FieldRef) => ref.slice(ref.indexOf(".") + 1);
      relationships.push({
        id: relIds.allocate(`${from.id} ${fieldOf(cols[0]?.[0] as FieldRef)}`),
        from: from.id,
        to: to.id,
        from_columns: cols.map(([x]) => fieldOf(x)),
        to_columns: cols.map(([, y]) => fieldOf(y)),
        cardinality,
        active: true,
      });
    }
  }

  // ── Hierarchies, roles, catalog facts ──
  const datasets: Dataset[] = [];
  for (const s of states) {
    const cat = catalog.get(lower(s.unit.name));
    const hierarchyIds = new Map<DatasetState, SlugAllocator>();
    for (const path of [...s.unit.ds.drillPaths].sort((a, b) => compareCodeUnits(a.name, b.name))) {
      const refs = path.fields.map((f) => s.fields.get(lower(f)) ?? s.calcs.get(lower(f))?.field);
      const first = refs.find((r) => r !== undefined);
      const home = s.datasets.find((d) => first?.startsWith(`${d.dataset.id}.`));
      if (home === undefined) continue;
      const levels = path.fields.flatMap((f, i) => {
        const ref = refs[i];
        if (ref === undefined || !ref.startsWith(`${home.dataset.id}.`)) return [];
        return [
          { name: s.captions.get(lower(f)) ?? f, field: ref.slice(home.dataset.id.length + 1) },
        ];
      });
      const h: Hierarchy = {
        id: getOrSet(hierarchyIds, home, () => new SlugAllocator()).allocate(path.name),
        name: path.name,
        levels,
        hidden: false,
      };
      home.dataset.hierarchies.push(h);
    }
    for (const d of s.datasets) {
      const ds = d.dataset;
      ds.role = roleOf(ds.id, fromSets, toSets);
      if (cat !== undefined) applyCatalog(ds, cat);
      datasets.push(ds);
    }
    if (cat !== undefined) {
      for (const m of metrics) {
        if (!m.origin?.key?.startsWith(`calc:${s.unit.name}/`)) continue;
        const f = cat.fields.find((x) => lower(x.name) === lower(m.name));
        if (f?.sheets !== undefined) m.usage = { referenced_by: f.sheets };
        if (cat.certified) m.certification = certification(cat);
      }
    }
  }
  datasets.sort((a, b) => compareCodeUnits(a.id, b.id));

  // ── Security: data source filters apply to everyone ──
  const rowFilters: RowFilter[] = [];
  for (const s of states) {
    for (const filter of s.unit.ds.filters) {
      const rf = rowFilter(filter, s, resolveIn(s, "final"), coverage);
      if (rf !== undefined) rowFilters.push(rf);
    }
    const cat = catalog.get(lower(s.unit.name));
    if (cat?.has_user_reference && !rowFilters.some((f) => f.dynamic)) {
      coverage.note(
        "user_reference",
        { type: "datasource", name: s.unit.name },
        "Tableau reports a user function (USERNAME, ISMEMBEROF, …) in this data source, but no user filter was found in its XML",
      );
    }
  }
  const roles: Role[] =
    rowFilters.length === 0
      ? []
      : [
          {
            id: "all_users",
            name: "All users",
            description:
              "Tableau has no roles: these data source filters apply to everyone who uses the data source.",
            model_permission: "read",
            row_filters: rowFilters.sort((a, b) => compareCodeUnits(a.dataset, b.dataset)),
            object_permissions: [],
          },
        ];

  // ── Model ──
  const only = units.length === 1 ? units[0] : undefined;
  const model: SemanticModel = {
    schema_version: SCHEMA_VERSION,
    id: raw.source,
    platform: "tableau",
    name: only?.name ?? "Tableau",
    datasources: [...datasources.values()].sort((a, b) => compareCodeUnits(a.id, b.id)),
    datasets,
    relationships,
    metrics,
    named_filters: [],
    parameters: parameters.sort((a, b) => compareCodeUnits(a.id, b.id)),
    calculation_groups: [],
    verified_queries: [],
    security: { roles },
    custom_extensions: [],
  };
  const onlyCatalog = only === undefined ? undefined : catalog.get(lower(only.name));
  if (onlyCatalog?.description !== undefined) model.description = onlyCatalog.description;
  return { model, report: coverage.report(model) };
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────

function lower(s: string): string {
  return s.toLowerCase();
}

function label(c: RawColumn): string {
  return c.caption ?? c.name;
}

function getOrSet<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let v = map.get(key);
  if (v === undefined) {
    v = make();
    map.set(key, v);
  }
  return v;
}

function columnBinding(
  table: Binding,
  r: { remote?: string; parent?: string },
  tables: ReturnType<typeof relationTables>,
): Binding {
  if (table.status !== "bound" && table.status !== "unbound") return { ...table };
  const out: Binding = { ...table };
  // In a physical join, each column comes from its own table.
  const own = tables.find((t) => t.name === r.parent);
  if (own?.type === "table" && table.status === "bound") {
    out.table = own.table;
    if (own.schema !== undefined) out.schema = own.schema;
  }
  if (r.remote !== undefined && table.status === "bound") out.column = r.remote;
  return out;
}

function roleOf(id: string, from: Set<string>, to: Set<string>): DatasetRole {
  if (from.has(id)) return "fact";
  if (to.has(id)) return "dimension";
  return "unknown";
}

/** Every `[name]` a formula refers to (the field part of `[T].[F]`). */
function refsOf(e: CalcExpr | undefined): string[] {
  if (e === undefined) return [];
  const out: string[] = [];
  const walk = (x: unknown) => {
    if (x === null || typeof x !== "object") return;
    const n = x as Record<string, unknown>;
    if (n["kind"] === "ref" && typeof n["name"] === "string") out.push(n["name"]);
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  };
  walk(e);
  return out;
}

/** `[Calculation_123]` → `[Profit Ratio]`, so a reader sees captions, not internal names. */
export function rewriteNames(formula: string, captions: Map<string, string>): string {
  return formula.replace(/\[((?:[^\]]|\]\])+)\]/g, (whole, inner: string) => {
    const caption = captions.get(lower(inner.replaceAll("]]", "]")));
    return caption === undefined ? whole : `[${caption.replaceAll("]", "]]")}]`;
  });
}

function parameter(c: RawColumn, id: string, unit: Unit | undefined): Parameter {
  const p = c.parameter as NonNullable<RawColumn["parameter"]>;
  const out: Parameter = {
    id,
    name: label(c),
    kind: "value",
    datatype: DATATYPES[c.datatype ?? ""] ?? "unknown",
    allowed_values: p.members.flatMap((m) => {
      const v = literalValue(m);
      return v === undefined ? [] : [v];
    }),
    choices: [],
    origin: { key: `parameter:${unit?.name ?? "Parameters"}/${c.name}` },
  };
  if (c.description !== undefined) out.description = c.description;
  const value = p.value === undefined ? undefined : literalValue(p.value);
  if (value !== undefined) out.default = value;
  const min = Number(p.range?.min);
  const max = Number(p.range?.max);
  if (
    p.domain === "range" &&
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    p.range?.min !== undefined &&
    p.range.max !== undefined
  ) {
    out.range = { min, max };
    const step = Number(p.range.step);
    if (p.range.step !== undefined && Number.isFinite(step)) out.range.step = step;
  }
  return out;
}

/** A formula literal (`"East"`, `500.`, `#2024-01-01#`, `true`) → a value. */
function literalValue(text: string): ValueNode | undefined {
  const parsed = parseCalc(text);
  if (!parsed.ok) return undefined;
  const e = parsed.value;
  switch (e.kind) {
    case "number":
    case "string":
    case "boolean":
      return { op: "literal", value: e.value };
    case "null":
      return { op: "literal", value: null };
    case "date":
      return {
        op: "literal",
        value: e.value,
        datatype: /\d[ T]\d/.test(e.value) ? "datetime" : "date",
      };
    case "unary":
      return e.op === "-" && e.arg.kind === "number"
        ? { op: "literal", value: -e.arg.value }
        : undefined;
  }
  return undefined;
}

function certification(cat: CatalogDatasource): NonNullable<Dataset["certification"]> {
  const out: NonNullable<Dataset["certification"]> = { status: "certified" };
  if (cat.certification_note !== undefined) out.note = cat.certification_note;
  return out;
}

function applyCatalog(ds: Dataset, cat: CatalogDatasource): void {
  if (cat.certified) ds.certification = certification(cat);
  if (cat.warnings.length > 0) {
    const warning = `Data quality warning: ${cat.warnings.join("; ")}`;
    ds.description = ds.description === undefined ? warning : `${ds.description}\n\n${warning}`;
  }
  if (cat.project !== undefined) ds.tags = [...ds.tags, `project:${cat.project}`];
  for (const f of ds.fields) {
    const c = cat.fields.find((x) => lower(x.name) === lower(f.name));
    const text = c?.description ?? c?.inherited_description;
    if (f.description === undefined && text !== undefined) f.description = text;
  }
}

/** A data source `<filter>` → a row filter on everyone. */
function rowFilter(
  filter: XmlElement,
  s: UnitState,
  resolve: CalcScope["resolve"],
  coverage: CoverageCollector,
): RowFilter | undefined {
  const column = unbracket(filter.attrs["column"] ?? "");
  const calc = s.calcs.get(lower(column));
  const target = resolve(column);
  const object = {
    type: "filter",
    name: `${s.unit.name}: ${s.captions.get(lower(column)) ?? column}`,
  };
  const predicate = filterPredicate(
    filter,
    target,
    calc?.parsed === undefined || calc.aggregate
      ? undefined
      : { parsed: calc.parsed, scope: { resolve } },
  );
  if (predicate === undefined) {
    coverage.unmapped(
      "filter_unmapped",
      object,
      `a ${filter.attrs["class"] ?? ""} data source filter was not mapped`,
    );
    return undefined;
  }
  const expressions =
    calc?.column.formula === undefined
      ? []
      : [
          {
            dialect: "tableau" as const,
            expression: rewriteNames(calc.column.formula, s.captions),
          },
        ];
  return {
    dataset: firstDataset(predicate) ?? calc?.home?.dataset.id ?? s.datasets[0]?.dataset.id ?? "",
    predicate,
    expressions,
    dynamic: USER_FUNCTIONS.test(calc?.column.formula ?? ""),
  };
}

/**
 * A worksheet or data source filter → a predicate on `target`. `condition` is set when the filter
 * keeps the rows where a boolean calculation is true; that calculation's condition is the predicate.
 */
export function filterPredicate(
  filter: XmlElement,
  target: Resolved | undefined,
  condition?: { parsed: CalcExpr; scope: CalcScope },
): Predicate | undefined {
  const cls = filter.attrs["class"];
  if (cls === "categorical") {
    const group = childOf(filter, "groupfilter");
    const members =
      group?.attrs["function"] === "member"
        ? [group]
        : group?.attrs["function"] === "union"
          ? childrenOf(group, "groupfilter")
          : undefined;
    if (members === undefined || members.some((m) => m.attrs["function"] !== "member"))
      return undefined;
    const values = members.map((m) => literalValue(m.attrs["member"] ?? ""));
    if (values.some((v) => v === undefined)) return undefined;
    // `member='true'` on a boolean calculation: the calculation's own condition.
    if (
      condition !== undefined &&
      values.length === 1 &&
      (values[0] as { value?: unknown }).value === true
    ) {
      return new CalcToIr(condition.scope).rowPredicate(condition.parsed);
    }
    if (target?.kind !== "field") return undefined;
    return values.length === 1
      ? { op: "compare", field: target.ref, cmp: "eq", value: values[0] as ValueNode }
      : { op: "in", field: target.ref, values: values as ValueNode[] };
  }
  if (cls === "quantitative" && target?.kind === "field") {
    const min = childOf(filter, "min")?.text.trim();
    const max = childOf(filter, "max")?.text.trim();
    const low = min === undefined ? undefined : literalValue(min);
    const high = max === undefined ? undefined : literalValue(max);
    if (low !== undefined && high !== undefined)
      return { op: "between", field: target.ref, low, high };
    if (low !== undefined) return { op: "compare", field: target.ref, cmp: "gte", value: low };
    if (high !== undefined) return { op: "compare", field: target.ref, cmp: "lte", value: high };
  }
  return undefined;
}
