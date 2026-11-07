/**
 * Legacy MBQL (4) → metric IR, best effort (docs/plans/platforms.md §9). Anything not mapped
 * becomes an opaque node; its reason is collected in `reasons`. The compiled query is always kept
 * next to the IR, so an opaque metric still has an exact query.
 */
import type {
  Comparator,
  FieldRef,
  LiteralNode,
  MetricExpr,
  OpaqueNode,
  Predicate,
  RowExpr,
  TimePeriod,
} from "@s2ac/core";

export interface MbqlScope {
  /** A numeric field ID → `dataset.field`. */
  field(id: number): FieldRef | undefined;
  /** A column name of the query's source model card → `dataset.field`. */
  namedField(name: string): FieldRef | undefined;
  /** A segment ID → its predicate. */
  segment(id: number): Predicate | undefined;
  /** A metric card ID → the metric ID. */
  metric(cardId: number): string | undefined;
}

const AGGREGATIONS: Record<string, "sum" | "avg" | "min" | "max" | "median" | "count_distinct"> = {
  sum: "sum",
  avg: "avg",
  min: "min",
  max: "max",
  median: "median",
  distinct: "count_distinct",
};

const COMPARATORS: Record<string, Comparator> = {
  "<": "lt",
  ">": "gt",
  "<=": "lte",
  ">=": "gte",
};

const TEXT: Record<string, "contains" | "starts_with" | "ends_with"> = {
  contains: "contains",
  "starts-with": "starts_with",
  "ends-with": "ends_with",
};

const ARITHMETIC = { "+": "add", "-": "subtract", "*": "multiply" } as const;

/** Metabase temporal units the IR has; `minute` and `hour` stay opaque. */
const PERIODS: Record<string, TimePeriod> = {
  day: "day",
  week: "week",
  month: "month",
  quarter: "quarter",
  year: "year",
};

type Clause = [string, ...unknown[]];

const isClause = (value: unknown): value is Clause =>
  Array.isArray(value) && typeof value[0] === "string";

const isRelativeDatetime = (value: unknown): value is Clause =>
  isClause(value) && value[0] === "relative-datetime";

export class Mbql {
  /** Why parts of the last mapped trees are opaque. */
  readonly reasons: string[] = [];

  constructor(private readonly scope: MbqlScope) {}

  /**
   * A metric card's query: exactly one aggregation over `dataset`, with the query's filter applied
   * to every aggregate in it.
   */
  metric(query: Record<string, unknown>, dataset: string): MetricExpr {
    const aggregations = query["aggregation"];
    if (!Array.isArray(aggregations) || aggregations.length !== 1) {
      return this.opaque("a metric needs exactly one aggregation", aggregations);
    }
    const expr = this.aggregation(aggregations[0], dataset);
    return query["filter"] === undefined ? expr : withFilter(expr, this.predicate(query["filter"]));
  }

  /** The metric cards a query aggregates, as metric IDs, in order of appearance. */
  metricsUsed(query: Record<string, unknown>): string[] {
    const found: string[] = [];
    const walk = (value: unknown) => {
      if (!Array.isArray(value)) return;
      if (value[0] === "metric" && typeof value[1] === "number") {
        const id = this.scope.metric(value[1]);
        if (id !== undefined && !found.includes(id)) found.push(id);
      }
      for (const v of value) walk(v);
    };
    walk(query["aggregation"]);
    return found;
  }

  aggregation(clause: unknown, dataset: string): MetricExpr {
    if (typeof clause === "number") return { op: "literal", value: clause };
    if (!isClause(clause)) return this.opaque("not an aggregation", clause);
    const [op, ...args] = clause;
    if (op === "aggregation-options") return this.aggregation(args[0], dataset);
    if (op === "count" || op === "cum-count") {
      if (op === "cum-count") return this.opaque("cumulative count", clause);
      return args.length === 0
        ? { op: "aggregate", agg: "count_rows", dataset }
        : { op: "aggregate", agg: "count", dataset, expr: this.row(args[0]) };
    }
    const agg = AGGREGATIONS[op];
    if (agg !== undefined) return { op: "aggregate", agg, dataset, expr: this.row(args[0]) };
    switch (op) {
      case "percentile":
        return typeof args[1] === "number"
          ? { op: "aggregate", agg: "percentile", dataset, expr: this.row(args[0]), p: args[1] }
          : this.opaque("percentile without a constant", clause);
      case "count-where":
        return { op: "aggregate", agg: "count_rows", dataset, filter: this.predicate(args[0]) };
      case "sum-where":
        return {
          op: "aggregate",
          agg: "sum",
          dataset,
          expr: this.row(args[0]),
          filter: this.predicate(args[1]),
        };
      case "share":
        return {
          op: "divide",
          numerator: {
            op: "aggregate",
            agg: "count_rows",
            dataset,
            filter: this.predicate(args[0]),
          },
          denominator: { op: "aggregate", agg: "count_rows", dataset },
          on_zero: "null",
        };
      case "metric": {
        const id = typeof args[0] === "number" ? this.scope.metric(args[0]) : undefined;
        return id === undefined
          ? this.opaque("unknown metric", clause)
          : { op: "metric", metric: id };
      }
      case "/":
        return this.divide(args.map((a) => this.aggregation(a, dataset)));
    }
    if (op in ARITHMETIC) {
      return {
        op: ARITHMETIC[op as keyof typeof ARITHMETIC],
        args: args.map((a) => this.aggregation(a, dataset)),
      };
    }
    return this.opaque(`aggregation "${op}" is not mapped`, clause);
  }

  row(clause: unknown): RowExpr {
    if (typeof clause === "number" || typeof clause === "string" || typeof clause === "boolean") {
      return { op: "literal", value: clause };
    }
    if (!isClause(clause)) return this.opaque("not an expression", clause);
    const [op, ...args] = clause;
    if (op === "field") {
      const ref = this.fieldRef(clause);
      return ref === undefined ? this.opaque("unknown field", clause) : { op: "field", field: ref };
    }
    if (op === "value") return this.row(args[0]);
    if (op === "/") return this.divide(args.map((a) => this.row(a)));
    if (op in ARITHMETIC) {
      return { op: ARITHMETIC[op as keyof typeof ARITHMETIC], args: args.map((a) => this.row(a)) };
    }
    return this.opaque(`expression "${op}" is not mapped`, clause);
  }

  predicate(clause: unknown): Predicate {
    if (!isClause(clause)) return this.opaque("not a filter", clause);
    const [op, ...args] = clause;
    if (op === "and" || op === "or") return { op, args: args.map((a) => this.predicate(a)) };
    if (op === "not") return { op: "not", arg: this.predicate(args[0]) };
    if (op === "segment") {
      const p = typeof args[0] === "number" ? this.scope.segment(args[0]) : undefined;
      return p ?? this.opaque("unknown segment", clause);
    }
    const field = this.fieldRef(args[0]);
    if (field === undefined) return this.opaque(`filter "${op}" on an unknown field`, clause);
    const values = args.slice(1);
    if (values.some(isRelativeDatetime))
      return this.relativeComparison(op, field, args[0], values, clause);
    switch (op) {
      case "=":
      case "!=":
      // MBQL 5 spells several values as `in` / `not-in`; same meaning.
      case "in":
      case "not-in": {
        const literals = values.map((v) => this.literal(v));
        if (literals.some((l) => l === undefined)) return this.opaque("non-constant value", clause);
        const nodes = literals as LiteralNode[];
        const p: Predicate =
          nodes.length === 1
            ? { op: "compare", field, cmp: "eq", value: nodes[0] as LiteralNode }
            : { op: "in", field, values: nodes };
        if (op === "=" || op === "in") return p;
        return p.op === "compare" ? { ...p, cmp: "ne" } : { op: "not", arg: p };
      }
      case "between": {
        const [low, high] = [this.literal(values[0]), this.literal(values[1])];
        return low && high
          ? { op: "between", field, low, high }
          : this.opaque("non-constant bounds", clause);
      }
      case "is-null":
        return { op: "is_null", field };
      case "time-interval":
        return this.timeInterval(field, values, clause);
      case "relative-time-interval":
        return this.relativeTimeInterval(field, values, clause);
      case "not-null":
        return { op: "not", arg: { op: "is_null", field } };
    }
    const cmp = COMPARATORS[op];
    if (cmp !== undefined) {
      const value = this.literal(values[0]);
      return value
        ? { op: "compare", field, cmp, value }
        : this.opaque("non-constant value", clause);
    }
    const match = TEXT[op];
    if (match !== undefined && typeof values[0] === "string") {
      const options = values[1] as Record<string, unknown> | undefined;
      return {
        op: "text",
        field,
        match,
        value: values[0],
        case_sensitive: options?.["case-sensitive"] !== false,
      };
    }
    return this.opaque(`filter "${op}" is not mapped`, clause);
  }

  /**
   * `["time-interval", field, n, unit, {include-current}]`, desugared the way Metabase does it:
   * `n < 0` covers n..-1 (n..0 with include-current), `n > 0` covers 1..n (0..n), and
   * `"current"`, `"last"`, `"next"` are 0, -1 and 1.
   */
  private timeInterval(field: FieldRef, values: unknown[], clause: unknown): Predicate {
    const [amount, unit, options] = values;
    const period = PERIODS[String(unit)];
    if (period === undefined)
      return this.opaque(`time-interval in "${unit}" is not mapped`, clause);
    const n = amount === "current" ? 0 : amount === "last" ? -1 : amount === "next" ? 1 : amount;
    if (typeof n !== "number" || !Number.isInteger(n)) {
      return this.opaque("time-interval with a non-integer amount", clause);
    }
    const current = (options as Record<string, unknown> | undefined)?.["include-current"] === true;
    const [start, end] = n < 0 ? [n, current ? 0 : -1] : n > 0 ? [current ? 0 : 1, n] : [0, 0];
    return { op: "relative_period", field, period, start, end };
  }

  /**
   * `["relative-time-interval", field, n, unit, offset, offset-unit]`: a `time-interval` moved by
   * `offset` periods. Metabase desugars it to the `n` whole periods before (or after) the current
   * one, shifted by the offset; mapped when both units match, otherwise opaque.
   */
  private relativeTimeInterval(field: FieldRef, values: unknown[], clause: unknown): Predicate {
    const [amount, unit, offset, offsetUnit] = values;
    const period = PERIODS[String(unit)];
    if (period === undefined || unit !== offsetUnit) {
      return this.opaque("relative-time-interval with different or unmapped units", clause);
    }
    if (!Number.isInteger(amount) || !Number.isInteger(offset) || amount === 0) {
      return this.opaque("relative-time-interval with a non-integer amount", clause);
    }
    const [n, k] = [amount as number, offset as number];
    const [start, end] = n < 0 ? [n, -1] : [1, n];
    return { op: "relative_period", field, period, start: start + k, end: end + k };
  }

  /**
   * A comparison against `["relative-datetime", n, unit]`. Metabase buckets the field to `unit`
   * and compares it with the start of the period `n` units from now, so `> -30 day` is the days
   * after the one 30 days ago: an open-ended `relative_period`.
   */
  private relativeComparison(
    op: string,
    field: FieldRef,
    fieldClause: unknown,
    values: unknown[],
    clause: unknown,
  ): Predicate {
    const fieldUnit = (isClause(fieldClause) ? fieldClause[2] : undefined) as
      | Record<string, unknown>
      | null
      | undefined;
    const offsets: number[] = [];
    let period: TimePeriod | undefined;
    for (const v of values) {
      const [, amount, unit = fieldUnit?.["temporal-unit"]] = isRelativeDatetime(v) ? v : [];
      const p = PERIODS[String(unit)];
      const n = amount === "current" ? 0 : amount;
      if (p === undefined || (period !== undefined && p !== period) || !Number.isInteger(n)) {
        return this.opaque("relative-datetime with an unmapped unit or amount", clause);
      }
      const bucket = fieldUnit?.["temporal-unit"];
      if (bucket !== undefined && bucket !== null && bucket !== "default" && bucket !== p) {
        return this.opaque("relative-datetime compared with a field in another unit", clause);
      }
      period = p;
      offsets.push(n as number);
    }
    const [a, b] = offsets as [number, number | undefined];
    const range = (start: number | undefined, end: number | undefined): Predicate => ({
      op: "relative_period",
      field,
      period: period as TimePeriod,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
    });
    switch (op) {
      case "=":
        return offsets.length === 1
          ? range(a, a)
          : this.opaque("= with several relative dates", clause);
      case "!=":
        return offsets.length === 1
          ? { op: "not", arg: range(a, a) }
          : this.opaque("!= with several relative dates", clause);
      case ">":
        return range(a + 1, undefined);
      case ">=":
        return range(a, undefined);
      case "<":
        return range(undefined, a - 1);
      case "<=":
        return range(undefined, a);
      case "between":
        return b !== undefined && a <= b
          ? range(a, b)
          : this.opaque("between with a non-relative or reversed bound", clause);
    }
    return this.opaque(`filter "${op}" with a relative date is not mapped`, clause);
  }

  /** `["field", <id>|<name>, opts]` → `dataset.field`. */
  fieldRef(clause: unknown): FieldRef | undefined {
    if (!isClause(clause) || clause[0] !== "field") return undefined;
    const target = clause[1];
    if (typeof target === "number") return this.scope.field(target);
    if (typeof target === "string") return this.scope.namedField(target);
    return undefined;
  }

  private literal(value: unknown): LiteralNode | undefined {
    if (isClause(value) && value[0] === "value") return this.literal(value[1]);
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      return { op: "literal", value };
    }
    return undefined;
  }

  private divide<N extends MetricExpr | RowExpr>(args: N[]): N {
    // Metabase compiles `/` so that dividing by zero gives null.
    return args.reduce(
      (numerator, denominator) =>
        ({ op: "divide", numerator, denominator, on_zero: "null" }) as unknown as N,
    );
  }

  private opaque(reason: string, fragment: unknown): OpaqueNode {
    this.reasons.push(reason);
    return { op: "opaque", reason, fragment: JSON.stringify(fragment) ?? "" };
  }
}

/** Applies a query filter to every aggregate in a metric tree; a metric reference is filtered. */
function withFilter(expr: MetricExpr, filter: Predicate): MetricExpr {
  switch (expr.op) {
    case "aggregate":
      return {
        ...expr,
        filter: expr.filter === undefined ? filter : { op: "and", args: [filter, expr.filter] },
      };
    case "metric":
      return {
        op: "in_context",
        modifiers: [{ op: "set_filter", predicate: filter, mode: "intersect" }],
        of: expr,
      };
    case "add":
    case "subtract":
    case "multiply":
      return { ...expr, args: expr.args.map((a) => withFilter(a, filter)) };
    case "divide":
      return {
        ...expr,
        numerator: withFilter(expr.numerator, filter),
        denominator: withFilter(expr.denominator, filter),
      };
    default:
      return expr;
  }
}

// ── MBQL 5 → legacy ─────────────────────────────────────────────────────────────────────────

/** Ops whose MBQL 5 options become the trailing legacy options map. */
const TRAILING_OPTIONS = new Set(["contains", "starts-with", "ends-with", "time-interval"]);

/**
 * A one-stage MBQL 5 query (`{stages: [{source-table, aggregation, filters}]}`) as legacy
 * `{source-table, aggregation, filter}` (a `source-card` becomes `card__<id>`), for measures, which Metabase stores only as MBQL 5.
 * MBQL 5 puts an options map second in every clause; legacy puts it last on `field` and a few
 * filters, and nowhere else. Undefined for anything that isn't one stage on a table.
 */
export function legacyFromMbql5(
  query: unknown,
  options: { firstStage?: boolean } = {},
): Record<string, unknown> | undefined {
  const stages = (query as { stages?: unknown })?.stages;
  if (!Array.isArray(stages) || stages.length === 0) return undefined;
  // Later stages work on the first one's results (post-aggregation filters, re-aggregation).
  if (stages.length > 1 && !options.firstStage) return undefined;
  const stage = stages[0] as Record<string, unknown>;
  const table = stage["source-table"];
  const card = stage["source-card"];
  if (typeof table !== "number" && typeof card !== "number") return undefined;
  const out: Record<string, unknown> = {
    "source-table": typeof table === "number" ? table : `card__${card}`,
  };
  // MBQL 5 refers to an aggregation by its `lib/uuid`; legacy by its position.
  const aggregations = Array.isArray(stage["aggregation"])
    ? (stage["aggregation"] as unknown[])
    : [];
  const position = new Map<unknown, number>(
    aggregations.map((a, i) => [
      (isClause(a) ? (a[1] as Record<string, unknown>) : {})?.["lib/uuid"],
      i,
    ]),
  );
  const convert = (value: unknown) => clause(value, position);
  for (const key of ["aggregation", "breakout", "order-by"]) {
    if (Array.isArray(stage[key])) out[key] = (stage[key] as unknown[]).map(convert);
  }
  if (typeof stage["limit"] === "number") out["limit"] = stage["limit"];
  const filters = Array.isArray(stage["filters"]) ? stage["filters"].map(convert) : [];
  if (filters.length === 1) out["filter"] = filters[0];
  if (filters.length > 1) out["filter"] = ["and", ...filters];
  return out;
}

function clause(value: unknown, position: ReadonlyMap<unknown, number>): unknown {
  if (!isClause(value)) return value;
  const [op, second, ...rest] = value;
  const isOptions = typeof second === "object" && second !== null && !Array.isArray(second);
  if (!isOptions) return [op, ...[second, ...rest].map((v) => clause(v, position))];
  const options = Object.fromEntries(
    Object.entries(second as Record<string, unknown>).filter(
      ([k]) => !k.startsWith("lib/") && k !== "base-type" && k !== "effective-type",
    ),
  );
  const args = rest.map((v) => clause(v, position));
  if (op === "field") return ["field", args[0], Object.keys(options).length > 0 ? options : null];
  if (op === "value") return args[0];
  if (op === "aggregation") return ["aggregation", position.get(args[0]) ?? args[0]];
  if (TRAILING_OPTIONS.has(op) && Object.keys(options).length > 0) return [op, ...args, options];
  return [op, ...args];
}
