/**
 * The canonical semantic model: a superset of Apache Ossie (ADR-2), with data sources and
 * bindings (ADR-10), presentation (ADR-11) and security (ADR-13). One `SemanticModel` per source.
 *
 * Conventions:
 * - IDs are slugs (see ids.ts); `name` keeps the platform's display name verbatim.
 * - Optional properties are omitted, never `undefined`. Lists are always present.
 * - No credentials and no personal data (names, e-mails, role members) ever go in here.
 */
import type { FieldRef } from "./ids.ts";
import type { MetricExpr, NullSemantics, Predicate, RowExpr, TimePeriod, ValueNode } from "./ir.ts";
import type { PlatformId } from "./platforms.ts";

/** Bumped on any breaking change to the canonical model's shape. */
export const SCHEMA_VERSION = 1;

// ── Shared shapes ───────────────────────────────────────────────────────────────────────────

/** Ossie `ai_context`. An Ossie string maps to `instructions`. */
export interface AiContext {
  instructions?: string;
  synonyms: string[];
  /** Example questions or usage notes. */
  examples: string[];
}

export const EXPRESSION_DIALECTS = [
  "dax",
  "m",
  "tableau",
  "mbql",
  "lookml",
  "sql",
  "mongodb",
  "other",
] as const;
export type ExpressionDialect = (typeof EXPRESSION_DIALECTS)[number];

/** An original expression, verbatim (Ossie `expression` entry). */
export interface Expression {
  dialect: ExpressionDialect;
  expression: string;
}

export const QUERY_LANGUAGES = ["sql", "mongodb", "dax", "mbql", "other"] as const;
export type QueryLanguage = (typeof QUERY_LANGUAGES)[number];

/** A query the source already has, kept verbatim (ADR-3). We never write our own. */
export interface NativeQuery {
  language: QueryLanguage;
  /** e.g. `postgres`, `snowflake`, `tsql`. */
  dialect?: string;
  text: string;
  /** `source`: written by a person in the BI tool. `bi_compiled`: compiled by the BI tool. */
  origin: "source" | "bi_compiled";
  /** The collection a MongoDB pipeline runs on. */
  collection?: string;
}

/** The platform's own key for an object. For traceability only; outputs must not rely on it. */
export interface Origin {
  /** Lineage tag, numeric ID, LUID, … */
  key?: string;
  /** Path of the object within the source, e.g. `tables/Sales.tmdl#measure:Margin`. */
  path?: string;
}

export interface Usage {
  views?: number;
  queries?: number;
  /** Number of visuals, cards or queries that reference the object. */
  referenced_by?: number;
  /** The window the counts cover. */
  period_days?: number;
}

export const CERTIFICATION_STATUSES = ["certified", "promoted", "deprecated", "none"] as const;

export interface Certification {
  status: (typeof CERTIFICATION_STATUSES)[number];
  note?: string;
}

/** Ownership by team only. Person names and e-mails are never stored (ADR-13). */
export interface Owner {
  team: string;
}

export interface CustomExtension {
  vendor_name: string;
  /** JSON text, as in Ossie. */
  data: string;
}

export const DATATYPES = [
  "string",
  "integer",
  "decimal",
  "boolean",
  "date",
  "datetime",
  "time",
  "binary",
  "json",
  "unknown",
] as const;
export type Datatype = (typeof DATATYPES)[number];

// ── Data sources and bindings (ADR-10) ──────────────────────────────────────────────────────

export const DATASOURCE_KINDS = [
  "postgres",
  "mysql",
  "sqlserver",
  "oracle",
  "snowflake",
  "bigquery",
  "redshift",
  "databricks",
  "fabric",
  "duckdb",
  "sqlite",
  "h2",
  "mongodb",
  "file",
  "web",
  "unknown",
] as const;
export type DatasourceKind = (typeof DATASOURCE_KINDS)[number];

export const DATASOURCE_MODES = [
  "direct",
  "import",
  "extract",
  "live",
  "direct_lake",
  "unknown",
] as const;

export interface DataSource {
  id: string;
  name: string;
  kind: DatasourceKind;
  host?: string;
  database?: string;
  schema?: string;
  /** How the BI tool reaches the data. `import`/`extract` mean the BI tool holds a copy. */
  mode: (typeof DATASOURCE_MODES)[number];
  origin?: Origin;
}

export interface Binding {
  /**
   * `bound`: the physical location is known. `inferred`: guessed (e.g. by name). `unbound`: not
   * known. `bi_only`: exists only inside the BI tool (calculated tables, M transforms).
   */
  status: "bound" | "inferred" | "unbound" | "bi_only";
  datasource?: string;
  database?: string;
  schema?: string;
  table?: string;
  column?: string;
  /** Nested document path, for document stores. */
  path?: string[];
}

// ── Datasets, fields, relationships ─────────────────────────────────────────────────────────

export interface Hierarchy {
  id: string;
  name: string;
  description?: string;
  levels: Array<{ name: string; field: string }>;
  hidden: boolean;
}

export interface Field {
  id: string;
  name: string;
  label?: string;
  description?: string;
  ai_context?: AiContext;
  kind: "column" | "calculated";
  datatype: Datatype;
  dimension?: { is_time: boolean; time_grain?: TimePeriod };
  /** Platform meaning tag, e.g. Metabase `type/Currency`. */
  semantic_type?: string;
  expressions: Expression[];
  /** Row-level IR of a calculated field. */
  ir?: RowExpr;
  hidden: boolean;
  display_folder?: string;
  format?: string;
  /** Field ID (same dataset) this field sorts by. */
  sort_by?: string;
  /** Up to 20 distinct values, as text, for low-cardinality fields (filter literals). */
  sample_values?: string[];
  binding: Binding;
  origin?: Origin;
}

export const DATASET_ROLES = [
  "fact",
  "dimension",
  "date",
  "bridge",
  "measures",
  "parameter",
  "calculation_group",
  "unknown",
] as const;
export type DatasetRole = (typeof DATASET_ROLES)[number];

export interface Dataset {
  id: string;
  name: string;
  label?: string;
  description?: string;
  ai_context?: AiContext;
  /**
   * The domain (a display name) this dataset belongs to, when the driver splits a large model;
   * absent means one domain for the whole model.
   */
  domain?: string;
  role: DatasetRole;
  /** Field IDs. */
  primary_key: string[];
  unique_keys: string[][];
  fields: Field[];
  hierarchies: Hierarchy[];
  hidden: boolean;
  binding: Binding;
  /** Set when the dataset is defined by a query (custom SQL, `Value.NativeQuery`). */
  native_query?: NativeQuery;
  /** Defining expressions of calculated tables, M partitions, … */
  expressions: Expression[];
  usage?: Usage;
  certification?: Certification;
  owner?: Owner;
  tags: string[];
  origin?: Origin;
}

export const CARDINALITIES = ["many_to_one", "one_to_one", "many_to_many", "unknown"] as const;

export interface Relationship {
  id: string;
  /** The many side when the cardinality is known. */
  from: string;
  to: string;
  from_columns: string[];
  to_columns: string[];
  cardinality: (typeof CARDINALITIES)[number];
  active: boolean;
  cross_filter?: "single" | "both";
}

// ── Metrics ─────────────────────────────────────────────────────────────────────────────────

/** A time-intelligence variant recorded by the dedupe pass. */
export interface MetricVariant {
  metric: string;
  /** Composed label such as `ly`, `ytd`, `ytd_ly`, `rolling_12m`, `delta_ly`, `pct_delta_ly`. */
  kind: string;
}

export interface Metric {
  id: string;
  name: string;
  label?: string;
  /** Like `Dataset.domain`; absent means the domain of the metric's `dataset`. */
  domain?: string;
  /** The author's description, verbatim. */
  description?: string;
  /** Set by the definitions pass. */
  definition_en?: string;
  definition_source?: "author" | "template";
  ai_context?: AiContext;
  /** The dataset the metric is defined on, if the platform has one (Power BI home table). */
  dataset?: string;
  datatype?: Datatype;
  format?: string;
  display_folder?: string;
  hidden: boolean;
  native_query?: NativeQuery;
  expressions: Expression[];
  ir: MetricExpr;
  null_semantics: NullSemantics;
  /** Set by the dedupe pass. */
  variant_of?: string;
  variants: MetricVariant[];
  usage?: Usage;
  certification?: Certification;
  owner?: Owner;
  tags: string[];
  origin?: Origin;
}

// ── Other semantic objects ──────────────────────────────────────────────────────────────────

/** A reusable named predicate: Metabase segment, Looker filter, Snowflake named filter. */
export interface NamedFilter {
  id: string;
  name: string;
  description?: string;
  dataset?: string;
  predicate: Predicate;
  expressions: Expression[];
  origin?: Origin;
}

export interface Parameter {
  id: string;
  name: string;
  description?: string;
  /** `value`: a what-if or Tableau parameter. `field`: picks between fields or metrics. */
  kind: "value" | "field";
  datatype: Datatype;
  default?: ValueNode;
  allowed_values: ValueNode[];
  range?: { min: number; max: number; step?: number };
  /** For `field` parameters: the field references or metric IDs it switches between. */
  choices: Array<{ field: FieldRef } | { metric: string }>;
  origin?: Origin;
}

export interface CalculationItem {
  id: string;
  name: string;
  ordinal?: number;
  expressions: Expression[];
  /** Uses `selected_metric` for the metric the item applies to. */
  ir: MetricExpr;
  format?: string;
}

export interface CalculationGroup {
  id: string;
  name: string;
  dataset: string;
  precedence: number;
  items: CalculationItem[];
  origin?: Origin;
}

export interface VerifiedQuery {
  id: string;
  question: string;
  metrics: string[];
  dimensions: FieldRef[];
  native_query?: NativeQuery;
  /** Where it came from, e.g. `copilot_verified_answer`, `metabase_question`. */
  source: string;
  origin?: Origin;
}

// ── Security (ADR-13) ───────────────────────────────────────────────────────────────────────

export interface RowFilter {
  dataset: string;
  predicate: Predicate;
  expressions: Expression[];
  /** Depends on who is asking (`USERPRINCIPALNAME()`, user attributes). */
  dynamic: boolean;
}

export interface ObjectPermission {
  dataset: string;
  /** Omitted for a whole-dataset permission. */
  field?: string;
  access: "none" | "read";
}

export const MODEL_PERMISSIONS = ["read", "read_refresh", "admin", "none", "unknown"] as const;

/** A role, without its members (ADR-13). */
export interface Role {
  id: string;
  name: string;
  description?: string;
  model_permission: (typeof MODEL_PERMISSIONS)[number];
  row_filters: RowFilter[];
  object_permissions: ObjectPermission[];
  origin?: Origin;
}

export interface Security {
  roles: Role[];
}

// ── Presentation (ADR-11) ───────────────────────────────────────────────────────────────────

export const VISUAL_TYPES = [
  "bar",
  "column",
  "line",
  "area",
  "combo",
  "pie",
  "donut",
  "scatter",
  "table",
  "matrix",
  "card",
  "kpi",
  "gauge",
  "map",
  "funnel",
  "treemap",
  "waterfall",
  "text",
  "image",
  "other",
] as const;
export type VisualType = (typeof VISUAL_TYPES)[number];

/** A value a visual shows: a model metric, or an implicit aggregation (e.g. "Sum of Quantity"). */
export type VisualMeasure = { metric: string; label?: string } | { ir: MetricExpr; label?: string };

export interface Visual {
  id: string;
  type: VisualType;
  /** The platform's visual type, verbatim. */
  source_type: string;
  title?: string;
  measures: VisualMeasure[];
  dimensions: FieldRef[];
  filters: Predicate[];
  sort: Array<{ by: { metric: string } | { field: FieldRef }; direction: "asc" | "desc" }>;
  top_n?: { n: number; by?: { metric: string } };
  /** Content of a text visual, as markdown. */
  text?: string;
  /** Platform units; the dashboard prompt renderer rescales them. */
  layout: { x: number; y: number; width: number; height: number };
  origin?: Origin;
}

export interface Slicer {
  id: string;
  title?: string;
  field: FieldRef;
  mode: "single" | "multi" | "range" | "relative_date" | "search" | "unknown";
  /** The default selection, if any. */
  default?: Predicate;
}

export interface Page {
  id: string;
  name: string;
  ordinal: number;
  size?: { width: number; height: number };
  filters: Predicate[];
  slicers: Slicer[];
  visuals: Visual[];
  hidden: boolean;
  origin?: Origin;
}

export interface Report {
  id: string;
  name: string;
  description?: string;
  filters: Predicate[];
  pages: Page[];
  usage?: Usage;
  origin?: Origin;
}

export interface Presentation {
  reports: Report[];
}

// ── Glossary ────────────────────────────────────────────────────────────────────────────────

/** A business term the source tool defines (Metabase 0.59+ glossary). Not tied to one object. */
export interface GlossaryTerm {
  term: string;
  definition: string;
  synonyms: string[];
  origin?: Origin;
}

// ── The model ───────────────────────────────────────────────────────────────────────────────

export interface SemanticModel {
  schema_version: typeof SCHEMA_VERSION;
  /** The source ID from the config. */
  id: string;
  platform: PlatformId;
  name: string;
  description?: string;
  ai_context?: AiContext;
  datasources: DataSource[];
  datasets: Dataset[];
  relationships: Relationship[];
  metrics: Metric[];
  named_filters: NamedFilter[];
  parameters: Parameter[];
  calculation_groups: CalculationGroup[];
  verified_queries: VerifiedQuery[];
  security: Security;
  presentation?: Presentation;
  /** Business terms with definitions; absent when the source has none. */
  glossary?: GlossaryTerm[];
  custom_extensions: CustomExtension[];
}
