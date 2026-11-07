/**
 * The metric IR (ADR-3, ADR-8): a target-neutral tree that says what a metric computes in the
 * filter context of a question. Consuming agents translate it to SQL, MongoDB, DAX, … at runtime
 * using `ir-spec.md`; we never render queries. Every node is discriminated by `op`.
 *
 * The runtime op lists below drive validation and the spec generator (plan 3), so keep them in
 * step with the types.
 */
import type { FieldRef } from "./ids.ts";

/** Bumped when the meaning or shape of any IR construct changes. Recorded in manifest.json. */
export const IR_VERSION = 2;

export const AGGREGATIONS = [
  "sum",
  "avg",
  "min",
  "max",
  "count",
  "count_rows",
  "count_distinct",
  "median",
  "percentile",
  "stddev_samp",
  "stddev_pop",
  "var_samp",
  "var_pop",
] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

export const COMPARATORS = ["eq", "ne", "lt", "lte", "gt", "gte"] as const;
export type Comparator = (typeof COMPARATORS)[number];

export const TIME_PERIODS = ["day", "week", "month", "quarter", "year"] as const;
export type TimePeriod = (typeof TIME_PERIODS)[number];

export const SCALAR_FUNCTIONS = [
  "abs",
  "ceiling",
  "coalesce",
  "exp",
  "floor",
  "ln",
  "log10",
  "max_of",
  "min_of",
  "mod",
  "power",
  "round",
  "sign",
  "sqrt",
  "trunc",
] as const;
export type ScalarFunction = (typeof SCALAR_FUNCTIONS)[number];

export const TEXT_MATCHES = ["contains", "starts_with", "ends_with"] as const;
export type TextMatch = (typeof TEXT_MATCHES)[number];

export const NULL_SEMANTICS = ["sql", "dax_blank"] as const;
/** `sql`: NULL propagates. `dax_blank`: BLANK acts as 0 in arithmetic and comparisons. */
export type NullSemantics = (typeof NULL_SEMANTICS)[number];

// ── Values ──────────────────────────────────────────────────────────────────────────────────

export interface LiteralNode {
  op: "literal";
  value: string | number | boolean | null;
  /** Set when a string literal is a date (`YYYY-MM-DD`) or datetime (ISO 8601). */
  datatype?: "date" | "datetime";
}

export interface ParameterNode {
  op: "parameter";
  parameter: string;
}

/** The querying user's identity, for dynamic row-level security (`USERPRINCIPALNAME()`). */
export interface CurrentUserNode {
  op: "current_user";
  attribute: "username" | "email" | "custom";
  /** The attribute name when `attribute` is `custom`. */
  name?: string;
}

export type ValueNode = LiteralNode | ParameterNode | CurrentUserNode;

// ── Shared composite nodes (used at row level and metric level) ─────────────────────────────

export interface ArithmeticNode<N> {
  op: "add" | "subtract" | "multiply";
  args: N[];
}

export interface DivideNode<N> {
  op: "divide";
  numerator: N;
  denominator: N;
  /** `null`: dividing by zero gives null/BLANK (DAX `DIVIDE`). `error`: it is an error (`/`). */
  on_zero: "null" | "error";
}

export interface NegateNode<N> {
  op: "negate";
  arg: N;
}

export interface FunctionNode<N> {
  op: "function";
  name: ScalarFunction;
  args: N[];
}

export interface IfNode<N> {
  op: "if";
  condition: Predicate;
  when_true: N;
  /** Omitted means null/BLANK. */
  when_false?: N;
}

/** Anything the driver could not map. The original lives in the owner's `expressions[]`. */
export interface OpaqueNode {
  op: "opaque";
  reason: string;
  /** The untranslated fragment, when only part of an expression is opaque. */
  fragment?: string;
}

// ── Row level ───────────────────────────────────────────────────────────────────────────────

export interface FieldNode {
  op: "field";
  field: FieldRef;
}

/** A per-row expression: inside `aggregate.expr`, predicates and calculated fields. */
export type RowExpr =
  | FieldNode
  | ValueNode
  | ArithmeticNode<RowExpr>
  | DivideNode<RowExpr>
  | NegateNode<RowExpr>
  | FunctionNode<RowExpr>
  | IfNode<RowExpr>
  | OpaqueNode;

// ── Metric level ────────────────────────────────────────────────────────────────────────────

export interface AggregateNode {
  op: "aggregate";
  agg: Aggregation;
  /** The dataset whose rows are aggregated (the iteration table of `SUMX`, the table of `SUM`). */
  dataset: string;
  /** What is aggregated per row. Omitted only for `count_rows`. */
  expr?: RowExpr;
  /** Rows to keep before aggregating (a filtered measure). */
  filter?: Predicate;
  /** Percentile in [0, 1], for `percentile` only. */
  p?: number;
}

export interface MetricRefNode {
  op: "metric";
  metric: string;
}

/** The metric a calculation group item is applied to (`SELECTEDMEASURE()`). */
export interface SelectedMetricNode {
  op: "selected_metric";
}

export interface InContextNode {
  op: "in_context";
  /** Applied in order to the question's filter context before evaluating `of`. */
  modifiers: ContextModifier[];
  of: MetricExpr;
}

export interface TimeNode {
  op: "time";
  time_field: FieldRef;
  transform: TimeTransform;
  of: MetricExpr;
}

/** Evaluates `of` once per distinct combination of `over` in the context, then aggregates. */
export interface IterateNode {
  op: "iterate";
  over: FieldRef[];
  agg: Exclude<Aggregation, "count_rows">;
  of: MetricExpr;
}

/** Evaluates `of` at a grain other than the question's (Tableau LOD expressions). */
export interface AtGrainNode {
  op: "at_grain";
  mode: "fixed" | "include" | "exclude";
  /** With `fixed`, an empty list means the grand total. */
  fields: FieldRef[];
  of: MetricExpr;
}

export type MetricExpr =
  | AggregateNode
  | MetricRefNode
  | SelectedMetricNode
  | LiteralNode
  | ParameterNode
  | ArithmeticNode<MetricExpr>
  | DivideNode<MetricExpr>
  | NegateNode<MetricExpr>
  | FunctionNode<MetricExpr>
  | IfNode<MetricExpr>
  | InContextNode
  | TimeNode
  | IterateNode
  | AtGrainNode
  | OpaqueNode;

// ── Context modifiers ───────────────────────────────────────────────────────────────────────

interface RemoveFiltersBase {
  op: "remove_filters";
  /** Keep the filters the user picked in the visual or report (`ALLSELECTED`). */
  keep_visual_selection?: boolean;
}

export type RemoveFilters = RemoveFiltersBase &
  (
    | { scope: "all" }
    | { scope: "dataset"; dataset: string }
    | { scope: "fields"; fields: FieldRef[] }
    | { scope: "dataset_except"; dataset: string; except: FieldRef[] }
  );

export interface SetFilter {
  op: "set_filter";
  predicate: Predicate;
  /** `replace`: drop existing filters on the predicate's fields first (DAX default). `intersect`: AND. */
  mode: "replace" | "intersect";
}

/** Joins through an otherwise inactive relationship (`USERELATIONSHIP`). */
export interface UseRelationship {
  op: "use_relationship";
  from: FieldRef;
  to: FieldRef;
}

export type ContextModifier = RemoveFilters | SetFilter | UseRelationship;

// ── Time transforms ─────────────────────────────────────────────────────────────────────────

export type TimeTransform =
  /** From the start of the period containing the context's last date to that date (YTD, QTD, MTD). */
  | { kind: "to_date"; period: TimePeriod /** Fiscal year end, `MM-DD`. */; year_end?: string }
  /** The context's dates moved by `offset` periods (`SAMEPERIODLASTYEAR` = year, -1). */
  | { kind: "shift"; period: TimePeriod; offset: number }
  /** The whole period `offset` periods away (`PARALLELPERIOD`, `PREVIOUSYEAR`). */
  | { kind: "parallel_period"; period: TimePeriod; offset: number }
  /** The trailing `count` periods ending at the context's last date (`DATESINPERIOD(…, -12, MONTH)`). */
  | { kind: "rolling"; period: TimePeriod; count: number };

// ── Predicates ──────────────────────────────────────────────────────────────────────────────

export type Predicate =
  | { op: "compare"; field: FieldRef; cmp: Comparator; value: ValueNode }
  | { op: "in"; field: FieldRef; values: ValueNode[] }
  /** Inclusive on both ends. */
  | { op: "between"; field: FieldRef; low: ValueNode; high: ValueNode }
  | { op: "is_null"; field: FieldRef }
  | { op: "text"; field: FieldRef; match: TextMatch; value: string; case_sensitive: boolean }
  /**
   * The date falls in whole periods `start`…`end` (inclusive) counted from the current one, which
   * contains today: `{period: "day", start: -30, end: -1}` is the 30 days before today. Relative to
   * when the query runs, not to the question's filter context (Metabase `time-interval`). A missing
   * `start` or `end` leaves that side open (Metabase `relative-datetime` comparisons); at least one
   * is set.
   */
  | { op: "relative_period"; field: FieldRef; period: TimePeriod; start?: number; end?: number }
  | { op: "and" | "or"; args: Predicate[] }
  | { op: "not"; arg: Predicate }
  /** Compares two expressions of the same level (e.g. `[Margin] > 0` inside `if`). */
  | { op: "compare_values"; left: IrExpr; cmp: Comparator; right: IrExpr }
  | { op: "is_blank"; arg: IrExpr }
  | OpaqueNode;

export type IrExpr = MetricExpr | RowExpr;
/** Any object in an IR tree that carries an `op`. */
export type IrNode = IrExpr | Predicate | ContextModifier;

// ── Runtime op lists ────────────────────────────────────────────────────────────────────────

export const IR_VALUE_OPS = ["literal", "parameter", "current_user"] as const;
export const IR_SHARED_OPS = [
  "add",
  "subtract",
  "multiply",
  "divide",
  "negate",
  "function",
  "if",
  "opaque",
] as const;
export const IR_ROW_OPS = ["field", ...IR_VALUE_OPS, ...IR_SHARED_OPS] as const;
export const IR_METRIC_OPS = [
  "aggregate",
  "metric",
  "selected_metric",
  "literal",
  "parameter",
  ...IR_SHARED_OPS,
  "in_context",
  "time",
  "iterate",
  "at_grain",
] as const;
export const IR_PREDICATE_OPS = [
  "compare",
  "in",
  "between",
  "is_null",
  "text",
  "relative_period",
  "and",
  "or",
  "not",
  "compare_values",
  "is_blank",
  "opaque",
] as const;
export const IR_CONTEXT_MODIFIERS = ["remove_filters", "set_filter", "use_relationship"] as const;
export const IR_TIME_TRANSFORMS = ["to_date", "shift", "parallel_period", "rolling"] as const;

/** Keys whose values are field references (a string or a list of them) anywhere in the IR. */
export const FIELD_REF_KEYS = ["field", "fields", "time_field", "over", "except", "from", "to"];

// ── Traversal ───────────────────────────────────────────────────────────────────────────────

/**
 * Calls `visit` for every node (every plain object with an `op`) in depth-first order,
 * including predicates and context modifiers. `path` is a JSON-path-like location.
 */
export function visitIr(
  root: unknown,
  visit: (node: IrNode, path: string) => void,
  path = "$",
): void {
  if (Array.isArray(root)) {
    root.forEach((item, i) => {
      visitIr(item, visit, `${path}[${i}]`);
    });
    return;
  }
  if (typeof root !== "object" || root === null) return;
  const record = root as Record<string, unknown>;
  if (typeof record["op"] === "string") visit(root as IrNode, path);
  for (const [key, child] of Object.entries(record)) {
    if (typeof child === "object" && child !== null) visitIr(child, visit, `${path}.${key}`);
  }
}

export interface IrRefs {
  fields: Set<FieldRef>;
  metrics: Set<string>;
  parameters: Set<string>;
  datasets: Set<string>;
}

/** Every field, metric, parameter and dataset an IR tree refers to. */
export function collectIrRefs(root: unknown): IrRefs {
  const refs: IrRefs = {
    fields: new Set(),
    metrics: new Set(),
    parameters: new Set(),
    datasets: new Set(),
  };
  visitIr(root, (node) => {
    const record = node as unknown as Record<string, unknown>;
    for (const key of FIELD_REF_KEYS) {
      const value = record[key];
      if (typeof value === "string") refs.fields.add(value as FieldRef);
      else if (Array.isArray(value)) {
        for (const v of value) if (typeof v === "string") refs.fields.add(v as FieldRef);
      }
    }
    if (node.op === "metric") refs.metrics.add(node.metric);
    if (node.op === "parameter") refs.parameters.add(node.parameter);
    if (node.op === "aggregate") refs.datasets.add(node.dataset);
    if (node.op === "remove_filters" && "dataset" in node) refs.datasets.add(node.dataset);
  });
  return refs;
}

/**
 * Returns a deep copy with every field, metric and dataset reference passed through the given
 * functions. Used to compare metrics across models by physical binding.
 */
export function mapIrRefs<T>(
  root: T,
  map: {
    field?: (ref: FieldRef) => string;
    metric?: (id: string) => string;
    dataset?: (id: string) => string;
  },
): T {
  const mapField = map.field ?? ((ref: FieldRef) => ref);
  const mapMetric = map.metric ?? ((id: string) => id);
  const mapDataset = map.dataset ?? ((id: string) => id);
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    const record = value as Record<string, unknown>;
    const isNode = typeof record["op"] === "string";
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(record)) {
      if (isNode && FIELD_REF_KEYS.includes(key) && typeof child === "string") {
        out[key] = mapField(child as FieldRef);
      } else if (isNode && FIELD_REF_KEYS.includes(key) && Array.isArray(child)) {
        out[key] = child.map((v) => (typeof v === "string" ? mapField(v as FieldRef) : walk(v)));
      } else if (isNode && record["op"] === "metric" && key === "metric") {
        out[key] = mapMetric(child as string);
      } else if (isNode && key === "dataset" && typeof child === "string") {
        out[key] = mapDataset(child);
      } else out[key] = walk(child);
    }
    return out;
  };
  return walk(root) as T;
}

export type IrStatus = "complete" | "partial" | "opaque";

/** `opaque` when the root is opaque, `partial` when any inner node is, else `complete`. */
export function irStatus(ir: MetricExpr | RowExpr): IrStatus {
  if (ir.op === "opaque") return "opaque";
  let partial = false;
  visitIr(ir, (node) => {
    if (node.op === "opaque") partial = true;
  });
  return partial ? "partial" : "complete";
}
