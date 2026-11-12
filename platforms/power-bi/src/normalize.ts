/**
 * TMDL → canonical model (docs/plans/platforms.md §10). Pure: a function of the raw bundle.
 * The Scanner fallback is turned into the same TMDL-shaped tree first (`scanner.ts`).
 */
import {
  type AiContext,
  type Binding,
  type CalculationGroup,
  compareCodeUnits,
  type DataSource,
  type Dataset,
  type DatasetRole,
  type Datatype,
  type Expression,
  type Field,
  type FieldRef,
  fieldRef,
  type Hierarchy,
  irStatus,
  type Metric,
  type MetricExpr,
  type NativeQuery,
  type NormalizeResult,
  type ObjectPermission,
  type Parameter,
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
import { readCopilot } from "./copilot.ts";
import type { DaxExpr } from "./dax/ast.ts";
import { parseDax } from "./dax/parser.ts";
import { type DaxScope, DaxToIr } from "./dax/to-ir.ts";
import { readLinguisticMetadata, type Synonyms, synonymKey } from "./linguistic.ts";
import { isMParameter, type MSource, readMSource } from "./m.ts";
import { FORMAT_SCANNER, type PbiPayload } from "./payload.ts";
import { scannerToTmdl } from "./scanner.ts";
import {
  annotation,
  childOf,
  childrenOf,
  flag,
  parseTmdl,
  prop,
  splitColumnRef,
  type TmdlNode,
  unquoteName,
} from "./tmdl.ts";

const DATATYPES: Record<string, Datatype> = {
  string: "string",
  int64: "integer",
  decimal: "decimal",
  double: "decimal",
  boolean: "boolean",
  datetime: "datetime",
  binary: "binary",
  variant: "unknown",
};

const SQL_DIALECTS: Partial<Record<DataSource["kind"], string>> = {
  sqlserver: "tsql",
  fabric: "tsql",
  postgres: "postgres",
  mysql: "mysql",
  oracle: "oracle",
  snowflake: "snowflake",
  bigquery: "bigquery",
  redshift: "redshift",
  databricks: "databricks",
};

const MODES: Record<string, DataSource["mode"]> = {
  import: "import",
  dual: "import",
  directquery: "direct",
  directlake: "direct_lake",
};

const PERMISSIONS: Record<string, Role["model_permission"]> = {
  read: "read",
  readrefresh: "read_refresh",
  administrator: "admin",
  none: "none",
};

const NOISE_TABLES = /^(LocalDateTable_|DateTableTemplate_)/;

interface TableInfo {
  node: TmdlNode;
  file: string;
  id: string;
  /** Column name (lowercase) → field ID. */
  columns: Map<string, string>;
}

export function normalize(raw: RawBundle<PbiPayload>): NormalizeResult {
  const coverage = new CoverageCollector("pbi");
  const files = parseFiles(raw);

  const all = (type: string) =>
    Object.entries(files).flatMap(([file, nodes]) =>
      nodes.filter((n) => n.type === type).map((node) => ({ node, file })),
    );
  const modelNode = all("model")[0]?.node;

  // ── Shared expressions: M queries and parameters ──
  const shared = new Map<string, string>();
  for (const { node } of all("expression")) {
    if (node.name === undefined) continue;
    shared.set(node.name, node.value ?? "");
  }

  // ── Tables, minus noise ──
  const tableNodes = all("table")
    .filter(({ node }) => node.name !== undefined)
    .sort((a, b) => compareCodeUnits(a.node.name ?? "", b.node.name ?? ""));
  const datasetIds = new SlugAllocator();
  const tables = new Map<string, TableInfo>();
  for (const { node, file } of tableNodes) {
    const name = node.name ?? "";
    if (NOISE_TABLES.test(name) || flag(node, "isPrivate")) {
      coverage.skipped(
        "auto_date_table",
        { type: "table", name },
        "Power BI's automatic date table",
      );
      continue;
    }
    const columns = new Map<string, string>();
    const fieldIds = new SlugAllocator();
    for (const c of childrenOf(node, "column").sort(byName)) {
      if (c.name === undefined || c.name.startsWith("RowNumber-")) continue;
      columns.set(c.name.toLowerCase(), fieldIds.allocate(c.name));
    }
    tables.set(name.toLowerCase(), { node, file, id: datasetIds.allocate(name), columns });
  }

  // ── Metric IDs, over every table's measures ──
  const measureNodes = [...tables.values()]
    .flatMap((t) => childrenOf(t.node, "measure").map((m) => ({ m, table: t })))
    .filter(({ m }) => m.name !== undefined)
    .sort((a, b) => compareCodeUnits(a.m.name ?? "", b.m.name ?? ""));
  const metricIds = new SlugAllocator();
  const measures = new Map<string, string>();
  for (const { m } of measureNodes)
    measures.set((m.name ?? "").toLowerCase(), metricIds.allocate(m.name ?? ""));

  const scope: DaxScope = {
    table: (name) => tables.get(name.toLowerCase())?.id,
    column: (table, name) => {
      const t = tables.get(table.toLowerCase());
      const f = t?.columns.get(name.toLowerCase());
      return t && f ? fieldRef(t.id, f) : undefined;
    },
    measure: (name) => measures.get(name.toLowerCase()),
  };

  // ── AI context: Copilot first, then Q&A linguistic metadata ──
  const copilot = raw.payload.scanner ? undefined : readCopilot(raw.payload.files);
  const linguistic: Synonyms = new Map();
  for (const { node } of all("culture")) {
    const lsdl = childOf(node, "linguisticMetadata")?.value;
    if (lsdl === undefined) continue;
    const read = readLinguisticMetadata(lsdl);
    if (read === undefined) {
      coverage.partial(
        "linguistic_unreadable",
        { type: "culture", name: node.name ?? "" },
        "linguistic metadata is not JSON; synonyms skipped",
      );
      continue;
    }
    for (const [k, v] of read.synonyms) if (!linguistic.has(k)) linguistic.set(k, v);
    if (read.dropped > 0) {
      coverage.skipped(
        "suggested_synonyms",
        { type: "culture", name: node.name ?? "" },
        `${read.dropped} thesaurus-suggested Q&A term(s) left out`,
      );
    }
  }
  const aiContext = (key: string): AiContext | undefined => {
    const synonyms = copilot?.synonyms.get(key) ?? linguistic.get(key);
    return synonyms === undefined ? undefined : { synonyms, examples: [] };
  };
  const aiHidden = (key: string) => copilot?.hidden.has(key) ?? false;
  if (copilot) {
    for (const path of copilot.verifiedAnswers) {
      coverage.partial(
        "verified_answer_opaque",
        {
          type: "verified_answer",
          name: path.replace(/^Copilot\/VerifiedAnswers\/definitions\//, ""),
        },
        "Copilot verified answer kept out: its visual definition is not mapped",
      );
    }
    for (const path of copilot.unreadable) {
      coverage.partial(
        "copilot_unreadable",
        { type: "file", name: path },
        "not valid JSON; skipped",
      );
    }
  }

  // ── Data sources and table bindings ──
  const sourceIds = new SlugAllocator();
  const datasources = new Map<string, DataSource>();
  const sourceOf = (s: MSource, mode: DataSource["mode"]): DataSource => {
    const key = `${s.kind}|${s.host ?? ""}|${s.database ?? ""}`;
    let ds = datasources.get(key);
    if (ds === undefined) {
      const name =
        [s.host, s.database].filter((x) => x !== undefined && x !== "").join("/") || s.connector;
      ds = { id: "", name, kind: s.kind, mode, origin: { key: s.connector } };
      if (s.host !== undefined) ds.host = s.host;
      if (s.database !== undefined) ds.database = s.database;
      datasources.set(key, ds);
    } else if (ds.mode !== mode && mode === "import") ds.mode = "import";
    return ds;
  };

  interface TableSource {
    binding: Binding;
    datasource?: DataSource;
    expressions: Expression[];
    native_query?: NativeQuery;
    calculated?: DaxExpr | undefined;
    calculatedText?: string;
  }
  const tableSources = new Map<string, TableSource>();
  for (const [key, t] of tables) {
    const name = t.node.name ?? "";
    const partition = childOf(t.node, "partition");
    const out: TableSource = { binding: { status: "bi_only" }, expressions: [] };
    tableSources.set(key, out);
    if (childOf(t.node, "calculationGroup") !== undefined || partition === undefined) continue;
    const mode = MODES[(prop(partition, "mode") ?? "import").toLowerCase()] ?? "unknown";
    const sourceText = prop(partition, "source");
    if (partition.value === "calculated") {
      out.expressions.push({ dialect: "dax", expression: sourceText ?? "" });
      out.calculatedText = sourceText ?? "";
      const parsed = parseDax(sourceText ?? "");
      out.calculated = parsed.ok ? parsed.value : undefined;
      continue;
    }
    if (partition.value === "entity") {
      const src = childOf(partition, "source");
      const entity = src ? prop(src, "entityName") : undefined;
      const rawExpr = src ? prop(src, "expressionSource") : undefined;
      const exprName = rawExpr === undefined ? undefined : unquoteName(rawExpr);
      const lake =
        exprName === undefined ? undefined : readMSource(shared.get(exprName) ?? "", shared);
      const ds = sourceOf(
        lake ?? { kind: "fabric", connector: "DirectLake", transforms: [] },
        mode,
      );
      out.datasource = ds;
      const schemaName = src ? prop(src, "schemaName") : undefined;
      const schema = schemaName === undefined ? undefined : unquoteName(schemaName);
      out.binding = { status: entity ? "bound" : "unbound", datasource: "" };
      if (schema !== undefined) out.binding.schema = schema;
      if (entity !== undefined) out.binding.table = entity;
      if (exprName !== undefined)
        out.expressions.push({ dialect: "m", expression: shared.get(exprName) ?? "" });
      continue;
    }
    // Power Query (M).
    out.expressions.push({ dialect: "m", expression: sourceText ?? "" });
    const m = readMSource(sourceText ?? "", shared);
    if (m === undefined && /#table\s*\(|Binary\.Decompress/.test(sourceText ?? "")) {
      coverage.blocker(
        "entered_data",
        { type: "table", name },
        "data typed into Power BI (Enter data); it exists only in Power BI",
      );
      continue;
    }
    if (m === undefined) {
      out.binding = { status: "unbound" };
      coverage.unmapped(
        "m_source",
        { type: "table", name },
        "the Power Query source was not recognised",
      );
      continue;
    }
    const ds = sourceOf(m, mode);
    out.datasource = ds;
    if (m.sql !== undefined) {
      out.native_query = { language: "sql", text: m.sql, origin: "source" };
      const dialect = SQL_DIALECTS[m.kind];
      if (dialect !== undefined) out.native_query.dialect = dialect;
    }
    if (m.table !== undefined || m.sql !== undefined) {
      out.binding = { status: m.table !== undefined ? "bound" : "unbound", datasource: "" };
      if (m.database !== undefined) out.binding.database = m.database;
      if (m.schema !== undefined) out.binding.schema = m.schema;
      if (m.table !== undefined) out.binding.table = m.table;
      if (m.transforms.length > 0) {
        coverage.partial(
          "m_transform",
          { type: "table", name },
          `Power Query reshapes the data (${m.transforms.join(", ")}); the warehouse table may differ`,
        );
      }
    } else {
      out.binding = { status: "bi_only", datasource: "" };
      coverage.blocker(
        "m_transform",
        { type: "table", name },
        `built by Power Query from a ${m.kind} source; there is no warehouse table to query`,
      );
    }
  }
  // Data source IDs, in name order.
  for (const ds of [...datasources.values()].sort(
    (a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.kind, b.kind),
  )) {
    ds.id = sourceIds.allocate(ds.name);
    if (ds.mode === "import") {
      coverage.blocker(
        "import_mode",
        { type: "datasource", id: ds.id, name: ds.name },
        "Import mode: Power BI holds a copy of this data, so its numbers can differ from the source",
      );
    }
  }
  for (const s of tableSources.values()) {
    if (s.binding.datasource !== undefined) {
      if (s.datasource === undefined) delete s.binding.datasource;
      else s.binding.datasource = s.datasource.id;
    }
  }

  // ── Relationships ──
  const relIds = new SlugAllocator();
  const relationships: Relationship[] = [];
  const fromTables = new Set<string>();
  const toTables = new Set<string>();
  const rels = all("relationship")
    .map(({ node }) => {
      const from = splitColumnRef(prop(node, "fromColumn") ?? "");
      const to = splitColumnRef(prop(node, "toColumn") ?? "");
      return { node, from, to };
    })
    .sort(
      (a, b) =>
        compareCodeUnits(relKey(a.from), relKey(b.from)) ||
        compareCodeUnits(relKey(a.to), relKey(b.to)),
    );
  for (const { node, from, to } of rels) {
    const fromRef = from && scope.column(from.table, from.column);
    const toRef = to && scope.column(to.table, to.column);
    if (from === undefined || to === undefined || fromRef === undefined || toRef === undefined) {
      const noise = [from?.table, to?.table].some((t) => t !== undefined && NOISE_TABLES.test(t));
      if (!noise)
        coverage.unmapped(
          "relationship_unresolved",
          { type: "relationship", name: node.name ?? "" },
          "a column of this relationship was not found",
        );
      continue;
    }
    const fromCard = (prop(node, "fromCardinality") ?? "many").toLowerCase();
    const toCard = (prop(node, "toCardinality") ?? "one").toLowerCase();
    let [a, b] = [fromRef, toRef];
    let cardinality: Relationship["cardinality"] = "many_to_one";
    if (fromCard === "one" && toCard === "one") cardinality = "one_to_one";
    else if (fromCard === "many" && toCard === "many") cardinality = "many_to_many";
    else if (fromCard === "one" && toCard === "many") [a, b] = [toRef, fromRef];
    const [fromDs, fromField] = a.split(".") as [string, string];
    const [toDs, toField] = b.split(".") as [string, string];
    fromTables.add(fromDs);
    toTables.add(toDs);
    relationships.push({
      id: relIds.allocate(`${fromDs} ${fromField}`),
      from: fromDs,
      to: toDs,
      from_columns: [fromField],
      to_columns: [toField],
      cardinality,
      active: (prop(node, "isActive") ?? "true").toLowerCase() !== "false",
      cross_filter:
        (prop(node, "crossFilteringBehavior") ?? "").toLowerCase() === "bothdirections"
          ? "both"
          : "single",
    });
  }

  // ── Datasets and fields ──
  const datasets: Dataset[] = [];
  const parameters: Parameter[] = [];
  const parameterIds = new SlugAllocator();
  const calculationGroups: CalculationGroup[] = [];
  const groupIds = new SlugAllocator();
  for (const [key, t] of tables) {
    const name = t.node.name ?? "";
    const src = tableSources.get(key) as TableSource;
    const group = childOf(t.node, "calculationGroup");
    const isFieldParameter = childrenOf(t.node, "column").some((c) =>
      childrenOf(c, "extendedProperty").some((e) => e.name === "ParameterMetadata"),
    );
    const columns = childrenOf(t.node, "column").filter(
      (c) => c.name !== undefined && t.columns.has(c.name.toLowerCase()),
    );
    const role: DatasetRole = group
      ? "calculation_group"
      : isFieldParameter
        ? "parameter"
        : (prop(t.node, "dataCategory") ?? "").toLowerCase() === "time"
          ? "date"
          : columns.length === 0 && childrenOf(t.node, "measure").length > 0
            ? "measures"
            : src.calculated !== undefined
              ? "unknown"
              : fromTables.has(t.id)
                ? "fact"
                : toTables.has(t.id)
                  ? "dimension"
                  : "unknown";
    if (src.calculatedText !== undefined && !isFieldParameter) {
      coverage.blocker(
        "calculated_table",
        { type: "table", id: t.id, name },
        "a DAX calculated table: it exists only in Power BI",
      );
    }
    const fields: Field[] = [];
    for (const c of [...columns].sort(byName)) {
      const fieldId = t.columns.get((c.name ?? "").toLowerCase()) as string;
      fields.push(field(c, fieldId, t, src.binding, scope, coverage, aiContext, aiHidden));
    }
    const order = new Map(columns.map((c, i) => [c.name, i]));
    fields.sort((x, y) => (order.get(x.name) ?? 0) - (order.get(y.name) ?? 0));
    const hierarchies: Hierarchy[] = [];
    const hierarchyIds = new SlugAllocator();
    for (const h of childrenOf(t.node, "hierarchy").sort(byName)) {
      const levels = childrenOf(h, "level").flatMap((l) => {
        const col = prop(l, "column");
        const f = col === undefined ? undefined : t.columns.get(unquoteName(col).toLowerCase());
        return f === undefined ? [] : [{ name: l.name ?? "", field: f }];
      });
      const out: Hierarchy = {
        id: hierarchyIds.allocate(h.name ?? ""),
        name: h.name ?? "",
        levels,
        hidden: flag(h, "isHidden"),
      };
      if (h.description !== undefined) out.description = h.description;
      hierarchies.push(out);
    }
    const dataset: Dataset = {
      id: t.id,
      name,
      role,
      primary_key: columns
        .filter((c) => flag(c, "isKey"))
        .map((c) => t.columns.get((c.name ?? "").toLowerCase()) as string),
      unique_keys: [],
      fields,
      hierarchies,
      hidden: flag(t.node, "isHidden") || aiHidden(synonymKey(name)),
      binding: src.binding,
      expressions: src.expressions,
      tags: [],
      origin: originOf(t.node, t.file),
    };
    if (t.node.description !== undefined) dataset.description = t.node.description;
    const ai = aiContext(synonymKey(name));
    if (ai !== undefined) dataset.ai_context = ai;
    if (src.native_query !== undefined) dataset.native_query = src.native_query;
    datasets.push(dataset);

    if (group) {
      calculationGroups.push(calculationGroup(group, t, groupIds.allocate(name), scope, coverage));
    }
    if (isFieldParameter) {
      const p = fieldParameter(t, src, parameterIds.allocate(name), scope, coverage);
      if (p !== undefined) parameters.push(p);
    }
  }
  datasets.sort((a, b) => compareCodeUnits(a.id, b.id));

  // ── M parameters: they steer refresh (server names, incremental-refresh ranges), and no
  // question can set them, so they are not model parameters.
  const mParameters = [...shared].filter(([, text]) => isMParameter(text)).map(([name]) => name);
  if (mParameters.length > 0) {
    coverage.skipped(
      "m_parameters",
      { type: "model", name: raw.payload.name || raw.source },
      `${mParameters.length} Power Query parameter(s) left out; they only affect data refresh: ${mParameters.sort(compareCodeUnits).join(", ")}`,
    );
  }
  parameters.sort((a, b) => compareCodeUnits(a.id, b.id));

  // ── Metrics ──
  const metrics: Metric[] = [];
  for (const { m, table } of measureNodes) {
    const name = m.name ?? "";
    const id = measures.get(name.toLowerCase()) as string;
    const text = m.value ?? "";
    const expressions: Expression[] = [{ dialect: "dax", expression: text }];
    const kpi = childOf(m, "kpi");
    if (kpi !== undefined) {
      const parts = ["targetExpression", "statusExpression", "trendExpression"].filter(
        (k) => prop(kpi, k) !== undefined,
      );
      for (const k of parts) expressions.push({ dialect: "dax", expression: prop(kpi, k) ?? "" });
      coverage.note(
        "kpi",
        { type: "measure", id, name },
        `KPI ${parts.map((p) => p.replace("Expression", "")).join(", ")} kept as extra DAX expressions after the measure's own`,
      );
    }
    const ir = daxMetric(text, scope, {}, coverage, { type: "measure", id, name });
    const metric: Metric = {
      id,
      name,
      dataset: table.id,
      hidden: flag(m, "isHidden") || aiHidden(synonymKey(table.node.name ?? "", name)),
      expressions,
      ir,
      null_semantics: "dax_blank",
      variants: [],
      tags: [],
      origin: originOf(m, table.file, "measure"),
    };
    if (m.description !== undefined) metric.description = m.description;
    const format = prop(m, "formatString");
    if (format !== undefined) metric.format = format;
    const folder = prop(m, "displayFolder");
    if (folder !== undefined) metric.display_folder = folder;
    const ai = aiContext(synonymKey(table.node.name ?? "", name));
    if (ai !== undefined) metric.ai_context = ai;
    metrics.push(metric);
  }
  metrics.sort((a, b) => compareCodeUnits(a.id, b.id));

  // ── Security ──
  const roleIds = new SlugAllocator();
  const roles: Role[] = all("role")
    .filter(({ node }) => node.name !== undefined)
    .sort((a, b) => byName(a.node, b.node))
    .map(({ node, file }) =>
      role(node, file, roleIds.allocate(node.name ?? ""), scope, tables, coverage),
    );

  // ── Model ──
  const model: SemanticModel = {
    schema_version: SCHEMA_VERSION,
    id: raw.source,
    platform: "power-bi",
    name: raw.payload.name || modelNode?.name || raw.source,
    datasources: [...datasources.values()].sort((a, b) => compareCodeUnits(a.id, b.id)),
    datasets,
    relationships,
    metrics,
    named_filters: [],
    parameters,
    calculation_groups: calculationGroups.sort((a, b) => compareCodeUnits(a.id, b.id)),
    verified_queries: [],
    security: { roles },
    custom_extensions: [],
  };
  if (modelNode?.description !== undefined) model.description = modelNode.description;
  if (copilot && (copilot.instructions !== undefined || copilot.examples.length > 0)) {
    const ai: AiContext = { synonyms: [], examples: copilot.examples };
    if (copilot.instructions !== undefined) ai.instructions = copilot.instructions;
    model.ai_context = ai;
  }
  if (raw.format === FORMAT_SCANNER) {
    coverage.partial(
      "scanner_lossy",
      { type: "model", name: model.name },
      "read through the Admin Scanner: no hierarchies, formats, calculation groups, descriptions of columns or Copilot context",
    );
    const err = raw.payload.scanner?.schemaRetrievalError;
    if (err !== undefined)
      coverage.partial(
        "scanner_schema_error",
        { type: "model", name: model.name },
        `the Scanner could not read the schema: ${err}`,
      );
  }
  return { model, report: coverage.report(model) };
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────

function parseFiles(raw: RawBundle<PbiPayload>): Record<string, TmdlNode[]> {
  if (raw.format === FORMAT_SCANNER && raw.payload.scanner)
    return scannerToTmdl(raw.payload.scanner);
  const out: Record<string, TmdlNode[]> = {};
  for (const path of Object.keys(raw.payload.files).sort(compareCodeUnits)) {
    if (path.endsWith(".tmdl"))
      out[path.replace(/^definition\//, "")] = parseTmdl(raw.payload.files[path] ?? "");
  }
  return out;
}

function byName(a: TmdlNode, b: TmdlNode): number {
  return compareCodeUnits(a.name ?? "", b.name ?? "");
}

function relKey(ref: { table: string; column: string } | undefined): string {
  return ref === undefined ? "" : `${ref.table}\u0000${ref.column}`;
}

function originOf(node: TmdlNode, file: string, kind?: string): { key?: string; path: string } {
  const path = kind === undefined ? file : `${file}#${kind}:${node.name ?? ""}`;
  const tag = prop(node, "lineageTag");
  return tag === undefined ? { path } : { key: tag, path };
}

function field(
  c: TmdlNode,
  id: string,
  t: TableInfo,
  tableBinding: Binding,
  scope: DaxScope,
  coverage: CoverageCollector,
  aiContext: (key: string) => AiContext | undefined,
  aiHidden: (key: string) => boolean,
): Field {
  const name = c.name ?? "";
  const tableName = t.node.name ?? "";
  const rawType = (prop(c, "dataType") ?? "").toLowerCase();
  let datatype = DATATYPES[rawType] ?? "unknown";
  if (datatype === "datetime") {
    const underlying = annotation(c, "UnderlyingDateTimeDataType")?.toLowerCase();
    if (underlying === "date") datatype = "date";
    else if (underlying === "time") datatype = "time";
  }
  const calculated = c.value !== undefined;
  const out: Field = {
    id,
    name,
    kind: calculated ? "calculated" : "column",
    datatype,
    expressions: calculated ? [{ dialect: "dax", expression: c.value ?? "" }] : [],
    hidden: flag(c, "isHidden") || aiHidden(synonymKey(tableName, name)),
    binding: calculated ? { status: "bi_only" } : columnBinding(c, tableBinding),
    origin: originOf(c, t.file, "column"),
  };
  if (datatype === "date" || datatype === "datetime") {
    out.dimension =
      datatype === "date" && flag(c, "isKey")
        ? { is_time: true, time_grain: "day" }
        : { is_time: true };
  }
  if (c.description !== undefined) out.description = c.description;
  const category = prop(c, "dataCategory");
  if (category !== undefined) out.semantic_type = category;
  const format = prop(c, "formatString");
  if (format !== undefined) out.format = format;
  const folder = prop(c, "displayFolder");
  if (folder !== undefined) out.display_folder = folder;
  const sortBy = prop(c, "sortByColumn");
  const sortId =
    sortBy === undefined ? undefined : t.columns.get(unquoteName(sortBy).toLowerCase());
  if (sortId !== undefined && sortId !== id) out.sort_by = sortId;
  const ai = aiContext(synonymKey(tableName, name));
  if (ai !== undefined) out.ai_context = ai;
  if (calculated) {
    const parsed = parseDax(c.value ?? "");
    const object = { type: "column", id: `${t.id}.${id}`, name: `${tableName}[${name}]` };
    if (!parsed.ok) {
      out.ir = { op: "opaque", reason: `DAX did not parse: ${parsed.error.message}` };
      coverage.unmapped(
        "dax_parse_error",
        object,
        `${parsed.error.message} at ${parsed.error.line}:${parsed.error.column}`,
      );
    } else {
      const mapper = new DaxToIr(scope, { rowTable: tableName });
      out.ir = mapper.row(parsed.value);
      if (mapper.reasons.length > 0)
        coverage.unmapped("dax_unmapped", object, [...new Set(mapper.reasons)].join("; "));
    }
  }
  return out;
}

function columnBinding(c: TmdlNode, table: Binding): Binding {
  if (table.status !== "bound") return { ...table };
  const source = prop(c, "sourceLineageTag") ?? prop(c, "sourceColumn");
  return source === undefined
    ? { ...table }
    : { ...table, column: source.replace(/^\[(.*)\]$/, "$1") };
}

function daxMetric(
  text: string,
  scope: DaxScope,
  options: { selectedMeasure?: boolean },
  coverage: CoverageCollector,
  object: { type: string; id: string; name: string },
): MetricExpr {
  const parsed = parseDax(text);
  if (!parsed.ok) {
    coverage.unmapped(
      "dax_parse_error",
      object,
      `${parsed.error.message} at ${parsed.error.line}:${parsed.error.column}`,
    );
    return { op: "opaque", reason: `DAX did not parse: ${parsed.error.message}` };
  }
  const mapper = new DaxToIr(scope, options);
  const ir = mapper.metric(parsed.value);
  if (irStatus(ir) !== "complete") {
    coverage.unmapped("dax_unmapped", object, [...new Set(mapper.reasons)].join("; "));
  }
  return ir;
}

function calculationGroup(
  group: TmdlNode,
  t: TableInfo,
  id: string,
  scope: DaxScope,
  coverage: CoverageCollector,
): CalculationGroup {
  const itemIds = new SlugAllocator();
  const items = childrenOf(group, "calculationItem").map((item, i) => {
    const name = item.name ?? "";
    const itemId = itemIds.allocate(name);
    const expressions: Expression[] = [{ dialect: "dax", expression: item.value ?? "" }];
    const formatDef = prop(item, "formatStringDefinition");
    const ir = daxMetric(item.value ?? "", scope, { selectedMeasure: true }, coverage, {
      type: "calculation_item",
      id: `${id}.${itemId}`,
      name: `${t.node.name}[${name}]`,
    });
    const ordinal = Number(prop(item, "ordinal") ?? i);
    const out: CalculationGroup["items"][number] = { id: itemId, name, ordinal, expressions, ir };
    const literal =
      formatDef === undefined ? undefined : /^"((?:[^"]|"")*)"$/.exec(formatDef.trim());
    if (literal) out.format = (literal[1] ?? "").replaceAll('""', '"');
    else if (formatDef !== undefined) expressions.push({ dialect: "dax", expression: formatDef });
    return out;
  });
  return {
    id,
    name: t.node.name ?? "",
    dataset: t.id,
    precedence: Number(prop(group, "precedence") ?? 0),
    items: items.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0)),
    origin: originOf(t.node, t.file),
  };
}

/** A field parameter: a calculated table of `("label", NAMEOF(ref), order)` rows. */
function fieldParameter(
  t: TableInfo,
  src: { calculated?: DaxExpr | undefined },
  id: string,
  scope: DaxScope,
  coverage: CoverageCollector,
): Parameter | undefined {
  const name = t.node.name ?? "";
  const rows = src.calculated?.kind === "table_constructor" ? src.calculated.rows : undefined;
  if (rows === undefined) {
    coverage.unmapped(
      "field_parameter",
      { type: "table", id: t.id, name },
      "field parameter rows were not a table constructor",
    );
    return undefined;
  }
  const choices: Parameter["choices"] = [];
  const labels: ValueNode[] = [];
  for (const row of rows) {
    const label = row[0];
    const target = row[1];
    const ref = target?.kind === "call" && target.name === "NAMEOF" ? target.args[0] : undefined;
    if (ref?.kind !== "column") continue;
    const metric = scope.measure(ref.name);
    const fieldR: FieldRef | undefined =
      ref.table === undefined ? undefined : scope.column(ref.table, ref.name);
    if (fieldR !== undefined) choices.push({ field: fieldR });
    else if (metric !== undefined) choices.push({ metric });
    else {
      coverage.unmapped(
        "field_parameter",
        { type: "table", id: t.id, name },
        `choice ${ref.name} was not found`,
      );
      continue;
    }
    if (label?.kind === "string") labels.push({ op: "literal", value: label.value });
  }
  const out: Parameter = {
    id,
    name,
    kind: "field",
    datatype: "string",
    allowed_values: labels,
    choices,
    origin: originOf(t.node, t.file),
  };
  if (t.node.description !== undefined) out.description = t.node.description;
  return out;
}

const DYNAMIC = /\b(USERPRINCIPALNAME|USERNAME|USEROBJECTID|CUSTOMDATA)\s*\(/i;

function role(
  node: TmdlNode,
  file: string,
  id: string,
  scope: DaxScope,
  tables: Map<string, TableInfo>,
  coverage: CoverageCollector,
): Role {
  const rowFilters: RowFilter[] = [];
  const objectPermissions: ObjectPermission[] = [];
  for (const p of childrenOf(node, "tablePermission")) {
    const t = tables.get((p.name ?? "").toLowerCase());
    if (t === undefined) continue;
    if ((prop(p, "metadataPermission") ?? "").toLowerCase() === "none") {
      objectPermissions.push({ dataset: t.id, access: "none" });
    }
    for (const c of childrenOf(p, "columnPermission")) {
      const fieldId = t.columns.get((c.name ?? "").toLowerCase());
      const access = (prop(c, "metadataPermission") ?? c.value ?? "").toLowerCase();
      if (fieldId !== undefined && access === "none")
        objectPermissions.push({ dataset: t.id, field: fieldId, access: "none" });
    }
    if (p.value === undefined || p.value.trim() === "") continue;
    const parsed = parseDax(p.value);
    const object = { type: "role", id, name: `${node.name}: ${p.name}` };
    let predicate: RowFilter["predicate"];
    if (!parsed.ok) {
      predicate = { op: "opaque", reason: `DAX did not parse: ${parsed.error.message}` };
      coverage.unmapped("dax_parse_error", object, parsed.error.message);
    } else {
      const mapper = new DaxToIr(scope, { rowTable: p.name ?? "" });
      predicate = mapper.rowPredicate(parsed.value);
      if (mapper.reasons.length > 0)
        coverage.unmapped("rls_unmapped", object, [...new Set(mapper.reasons)].join("; "));
    }
    rowFilters.push({
      dataset: t.id,
      predicate,
      expressions: [{ dialect: "dax", expression: p.value }],
      dynamic: DYNAMIC.test(p.value),
    });
  }
  const out: Role = {
    id,
    name: node.name ?? "",
    model_permission:
      PERMISSIONS[(prop(node, "modelPermission") ?? "read").toLowerCase()] ?? "unknown",
    row_filters: rowFilters.sort((a, b) => compareCodeUnits(a.dataset, b.dataset)),
    object_permissions: objectPermissions.sort((a, b) =>
      compareCodeUnits(`${a.dataset}.${a.field ?? ""}`, `${b.dataset}.${b.field ?? ""}`),
    ),
    origin: { path: file },
  };
  if (node.description !== undefined) out.description = node.description;
  return out;
}
