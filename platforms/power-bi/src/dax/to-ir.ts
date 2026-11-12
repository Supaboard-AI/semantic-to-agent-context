/**
 * DAX AST → metric IR (ADR-3, ADR-4; docs/plans/platforms.md §10). Only patterns whose meaning
 * we are sure of are mapped; everything else becomes an `opaque` node with a reason, so the
 * original DAX (always kept in `expressions[]`) stays the source of truth.
 */
import type {
  Aggregation,
  Comparator,
  ContextModifier,
  FieldRef,
  MetricExpr,
  OpaqueNode,
  Predicate,
  RowExpr,
  ScalarFunction,
  TimePeriod,
  TimeTransform,
  ValueNode,
} from "@s2ac/core";
import type { DaxExpr } from "./ast.ts";

/** How DAX names resolve against the model being built. Lookups are case-insensitive. */
export interface DaxScope {
  /** Dataset ID of a table. */
  table(name: string): string | undefined;
  /** Field reference of a table's column. */
  column(table: string, name: string): FieldRef | undefined;
  /** Metric ID of a measure. */
  measure(name: string): string | undefined;
}

export interface DaxIrOptions {
  /** `SELECTEDMEASURE()` maps to `selected_metric` (calculation items only). */
  selectedMeasure?: boolean;
  /** Table name that gives unqualified `[Column]` references a row context (calculated columns). */
  rowTable?: string;
}

const SIMPLE_AGGREGATIONS: Record<string, Aggregation> = {
  SUM: "sum",
  AVERAGE: "avg",
  MIN: "min",
  MAX: "max",
  COUNT: "count",
  COUNTA: "count",
  MEDIAN: "median",
  DISTINCTCOUNTNOBLANK: "count_distinct",
  "STDEV.S": "stddev_samp",
  "STDEV.P": "stddev_pop",
  "VAR.S": "var_samp",
  "VAR.P": "var_pop",
};

const ITERATORS: Record<string, Exclude<Aggregation, "count_rows">> = {
  SUMX: "sum",
  AVERAGEX: "avg",
  MINX: "min",
  MAXX: "max",
  COUNTX: "count",
  COUNTAX: "count",
  MEDIANX: "median",
  "STDEVX.S": "stddev_samp",
  "STDEVX.P": "stddev_pop",
  "VARX.S": "var_samp",
  "VARX.P": "var_pop",
};

/** DAX scalar functions whose IR function has the same arguments and meaning. */
const SCALARS: Record<string, ScalarFunction> = {
  ABS: "abs",
  COALESCE: "coalesce",
  EXP: "exp",
  LN: "ln",
  LOG10: "log10",
  MOD: "mod",
  POWER: "power",
  ROUND: "round",
  SIGN: "sign",
  SQRT: "sqrt",
  TRUNC: "trunc",
};

const COMPARATORS: Record<string, Comparator> = {
  "=": "eq",
  "==": "eq",
  "<>": "ne",
  "<": "lt",
  "<=": "lte",
  ">": "gt",
  ">=": "gte",
};
const FLIPPED: Record<Comparator, Comparator> = {
  eq: "eq",
  ne: "ne",
  lt: "gt",
  lte: "gte",
  gt: "lt",
  gte: "lte",
};

const PERIODS: Record<string, TimePeriod> = {
  DAY: "day",
  MONTH: "month",
  QUARTER: "quarter",
  YEAR: "year",
};

interface Var {
  expr: DaxExpr;
  /** Filter-context depth where the variable was defined. */
  depth: number;
  env: Env;
}
type Env = ReadonlyMap<string, Var>;

/**
 * Maps one DAX expression. Create one per object; `reasons` collects why parts were opaque.
 *
 * Variables are inlined. A DAX variable is evaluated once, where it is defined, so a variable
 * used inside `CALCULATE` or an iterator (a different filter context) is not inlined: that use
 * becomes opaque.
 */
export class DaxToIr {
  readonly reasons: string[] = [];

  constructor(
    private readonly scope: DaxScope,
    private readonly options: DaxIrOptions = {},
  ) {}

  metric(e: DaxExpr): MetricExpr {
    return this.m(e, new Map(), 0);
  }

  row(e: DaxExpr): RowExpr {
    return this.r(e, this.options.rowTable, new Map());
  }

  /** A filter predicate in row context (RLS `tablePermission` filters, calculated columns). */
  rowPredicate(e: DaxExpr): Predicate {
    return this.p(e, "row", new Map(), 0, this.options.rowTable);
  }

  // ── Metric level ──────────────────────────────────────────────────────────────────────────

  private m(e: DaxExpr, env: Env, depth: number): MetricExpr {
    switch (e.kind) {
      case "number":
        return { op: "literal", value: e.value };
      case "string":
        return { op: "literal", value: e.value };
      case "boolean":
        return { op: "literal", value: e.value };
      case "date":
        return { op: "literal", value: e.value, datatype: "date" };
      case "column": {
        const metric = this.scope.measure(e.name);
        if (metric !== undefined && (e.table === undefined || !this.columnOf(e.table, e.name))) {
          return { op: "metric", metric };
        }
        return this.opaque("a column outside an aggregation needs a row context", e);
      }
      case "name": {
        const v = env.get(e.name.toLowerCase());
        if (v === undefined) return this.opaque(`unknown name ${e.name}`, e);
        if (v.depth !== depth) {
          return this.opaque(`variable ${e.name} is used in a different filter context`, e);
        }
        return this.m(v.expr, v.env, depth);
      }
      case "var":
        return this.m(e.body, this.bind(e, env, depth), depth);
      case "unary":
        if (e.op === "-") return { op: "negate", arg: this.m(e.arg, env, depth) };
        if (e.op === "+") return this.m(e.arg, env, depth);
        return this.opaque("NOT outside a condition", e);
      case "binary":
        return this.binaryMetric(e, env, depth);
      case "call":
        return this.callMetric(e, env, depth);
      default:
        return this.opaque(`${e.kind} is not a scalar value`, e);
    }
  }

  private bind(e: DaxExpr & { kind: "var" }, env: Env, depth: number): Env {
    const next = new Map(env);
    for (const v of e.vars) {
      next.set(v.name.toLowerCase(), { expr: v.expr, depth, env: new Map(next) });
    }
    return next;
  }

  private binaryMetric(e: DaxExpr & { kind: "binary" }, env: Env, depth: number): MetricExpr {
    const l = () => this.m(e.left, env, depth);
    const r = () => this.m(e.right, env, depth);
    switch (e.op) {
      case "+":
        return { op: "add", args: [l(), r()] };
      case "-":
        return { op: "subtract", args: [l(), r()] };
      case "*":
        return { op: "multiply", args: [l(), r()] };
      case "/":
        return { op: "divide", numerator: l(), denominator: r(), on_zero: "error" };
      case "^":
        return { op: "function", name: "power", args: [l(), r()] };
      default:
        return this.opaque(`operator ${e.op} gives a text or true/false value`, e);
    }
  }

  private callMetric(e: DaxExpr & { kind: "call" }, env: Env, depth: number): MetricExpr {
    const args = e.args;
    const a = (i: number) => args[i] ?? null;
    const name = e.name;

    const simple = SIMPLE_AGGREGATIONS[name];
    if (simple !== undefined && args.length === 1) {
      const col = this.fieldOf(a(0));
      if (col === undefined) return this.opaque(`${name} of something other than a column`, e);
      return {
        op: "aggregate",
        agg: simple,
        dataset: col.dataset,
        expr: { op: "field", field: col.ref },
      };
    }
    if ((name === "MIN" || name === "MAX") && args.length === 2) {
      return {
        op: "function",
        name: name === "MIN" ? "min_of" : "max_of",
        args: [this.m(arg(a(0)), env, depth), this.m(arg(a(1)), env, depth)],
      };
    }
    if (name === "DISTINCTCOUNT" && args.length === 1) {
      const col = this.fieldOf(a(0));
      if (col === undefined)
        return this.opaque("DISTINCTCOUNT of something other than a column", e);
      return distinctCountWithBlank(col.dataset, col.ref);
    }
    if (name === "COUNTROWS" && args.length === 1) return this.countRows(e, a(0), env, depth);

    const iterator = ITERATORS[name];
    if (iterator !== undefined && args.length === 2) return this.iterator(e, iterator, env, depth);

    const scalar = SCALARS[name];
    if (scalar !== undefined) {
      return { op: "function", name: scalar, args: args.map((x) => this.m(arg(x), env, depth)) };
    }

    switch (name) {
      case "BLANK":
        return { op: "literal", value: null };
      case "SELECTEDMEASURE":
        return this.options.selectedMeasure
          ? { op: "selected_metric" }
          : this.opaque("SELECTEDMEASURE outside a calculation item", e);
      case "DIVIDE": {
        const alt = a(2);
        if (alt !== null && !(alt.kind === "call" && alt.name === "BLANK")) {
          return this.opaque("DIVIDE with an alternate result", e);
        }
        return {
          op: "divide",
          numerator: this.m(arg(a(0)), env, depth),
          denominator: this.m(arg(a(1)), env, depth),
          on_zero: "null",
        };
      }
      case "IF":
      case "IF.EAGER": {
        const out: MetricExpr = {
          op: "if",
          condition: this.p(arg(a(0)), "metric", env, depth),
          when_true: this.m(arg(a(1)), env, depth),
        };
        return a(2) === null ? out : { ...out, when_false: this.m(arg(a(2)), env, depth) };
      }
      case "SWITCH":
        return this.switchMetric(e, env, depth);
      case "CALCULATE":
        return this.calculate(e, env, depth);
      case "TOTALYTD":
      case "TOTALQTD":
      case "TOTALMTD":
        return this.totalToDate(e, env, depth);
      default:
        return this.opaque(`DAX function ${name} is not mapped`, e);
    }
  }

  private countRows(e: DaxExpr, table: DaxExpr | null, env: Env, depth: number): MetricExpr {
    const dataset = this.tableOf(table);
    if (dataset !== undefined) return { op: "aggregate", agg: "count_rows", dataset: dataset.id };
    if (table?.kind === "call" && table.name === "FILTER" && table.args.length === 2) {
      const base = this.tableOf(table.args[0] ?? null);
      if (base !== undefined) {
        const filter = this.p(arg(table.args[1] ?? null), "row", env, depth + 1, base.name);
        return { op: "aggregate", agg: "count_rows", dataset: base.id, filter };
      }
    }
    return this.opaque("COUNTROWS of a table expression", e);
  }

  private iterator(
    e: DaxExpr & { kind: "call" },
    agg: Exclude<Aggregation, "count_rows">,
    env: Env,
    depth: number,
  ): MetricExpr {
    const table = e.args[0] ?? null;
    const body = arg(e.args[1] ?? null);
    // AVERAGEX(VALUES('Calendar'[Date]), [M]): evaluate per distinct value, then aggregate.
    if (
      table?.kind === "call" &&
      (table.name === "VALUES" || table.name === "DISTINCT") &&
      table.args.length === 1
    ) {
      const col = this.fieldOf(table.args[0] ?? null);
      if (col !== undefined) {
        return { op: "iterate", over: [col.ref], agg, of: this.m(body, env, depth + 1) };
      }
    }
    let base = this.tableOf(table);
    let filter: Predicate | undefined;
    if (base === undefined && table?.kind === "call" && table.name === "FILTER") {
      base = this.tableOf(table.args[0] ?? null);
      if (base !== undefined) {
        filter = this.p(arg(table.args[1] ?? null), "row", env, depth + 1, base.name);
      }
    }
    if (base === undefined) return this.opaque(`${e.name} over a table expression`, e);
    const expr = this.r(body, base.name, env, depth + 1);
    const out: MetricExpr = { op: "aggregate", agg, dataset: base.id, expr };
    return filter === undefined ? out : { ...out, filter };
  }

  private switchMetric(e: DaxExpr & { kind: "call" }, env: Env, depth: number): MetricExpr {
    const [subject, ...rest] = e.args;
    if (subject == null || rest.length < 2)
      return this.opaque("SWITCH needs value/result pairs", e);
    const pairs: Array<[DaxExpr, DaxExpr]> = [];
    for (let i = 0; i + 1 < rest.length; i += 2)
      pairs.push([arg(rest[i] ?? null), arg(rest[i + 1] ?? null)]);
    const fallback = rest.length % 2 === 1 ? rest[rest.length - 1] : undefined;
    const isTrue =
      subject.kind === "boolean"
        ? subject.value
        : subject.kind === "call" && subject.name === "TRUE" && subject.args.length === 0;
    let out: MetricExpr | undefined = fallback == null ? undefined : this.m(fallback, env, depth);
    for (const [when, then] of pairs.reverse()) {
      const condition: Predicate = isTrue
        ? this.p(when, "metric", env, depth)
        : {
            op: "compare_values",
            left: this.m(subject, env, depth),
            cmp: "eq",
            right: this.m(when, env, depth),
          };
      const node: MetricExpr = { op: "if", condition, when_true: this.m(then, env, depth) };
      out = out === undefined ? node : { ...node, when_false: out };
    }
    return out ?? this.opaque("empty SWITCH", e);
  }

  /** `CALCULATE(expr, filters…)`: one time-intelligence filter and/or context modifiers. */
  private calculate(e: DaxExpr & { kind: "call" }, env: Env, depth: number): MetricExpr {
    const [first, ...filters] = e.args;
    if (first == null) return this.opaque("CALCULATE without an expression", e);
    const modifiers: ContextModifier[] = [];
    const times: Array<{ field: FieldRef; transform: TimeTransform }> = [];
    for (const f of filters) {
      if (f === null) continue;
      const resolved = this.deref(f, env, depth);
      if (resolved === undefined) {
        return this.opaque("a CALCULATE filter uses a variable from another filter context", e);
      }
      const time = this.timeFilter(resolved, env, depth);
      if (time !== undefined) {
        times.push(time);
        continue;
      }
      const modifier = this.modifier(resolved, env, depth);
      if (modifier === undefined) return this.opaque("a CALCULATE filter is not mapped", f);
      modifiers.push(modifier);
    }
    if (times.length > 1) return this.opaque("CALCULATE with more than one date filter", e);
    let of = this.m(first, env, depth + 1);
    if (modifiers.length > 0) of = { op: "in_context", modifiers, of };
    const time = times[0];
    return time === undefined
      ? of
      : { op: "time", time_field: time.field, transform: time.transform, of };
  }

  /** Follows a bare variable name to its expression, if it was defined at this depth. */
  private deref(f: DaxExpr, env: Env, depth: number): DaxExpr | undefined {
    if (f.kind !== "name") return f;
    const v = env.get(f.name.toLowerCase());
    if (v === undefined) return f;
    return v.depth === depth ? this.deref(v.expr, v.env, depth) : undefined;
  }

  private totalToDate(e: DaxExpr & { kind: "call" }, env: Env, depth: number): MetricExpr {
    const period: TimePeriod =
      e.name === "TOTALYTD" ? "year" : e.name === "TOTALQTD" ? "quarter" : "month";
    const field = this.fieldOf(e.args[1] ?? null);
    if (field === undefined || e.args[0] == null) return this.opaque(`${e.name} arguments`, e);
    if (e.args.length > 3) return this.opaque(`${e.name} with a filter argument`, e);
    const transform: TimeTransform = { kind: "to_date", period };
    const third = e.args[2] ?? null;
    if (third !== null) {
      const yearEnd = period === "year" ? yearEndOf(third) : undefined;
      if (yearEnd === undefined) return this.opaque(`${e.name} with a filter argument`, e);
      transform.year_end = yearEnd;
    }
    return { op: "time", time_field: field.ref, transform, of: this.m(e.args[0], env, depth + 1) };
  }

  /** A `CALCULATE` filter that moves the date range. */
  private timeFilter(
    f: DaxExpr,
    env: Env,
    depth: number,
  ): { field: FieldRef; transform: TimeTransform } | undefined {
    if (f.kind !== "call") return undefined;
    const field = this.fieldOf(f.args[0] ?? null);
    if (field === undefined) return undefined;
    const n = f.args.length;
    switch (f.name) {
      case "SAMEPERIODLASTYEAR":
        return n === 1
          ? { field: field.ref, transform: { kind: "shift", period: "year", offset: -1 } }
          : undefined;
      case "DATESYTD":
      case "DATESQTD":
      case "DATESMTD": {
        const period: TimePeriod =
          f.name === "DATESYTD" ? "year" : f.name === "DATESQTD" ? "quarter" : "month";
        const transform: TimeTransform = { kind: "to_date", period };
        if (n === 2 && period === "year") {
          const yearEnd = yearEndOf(f.args[1] ?? null);
          if (yearEnd === undefined) return undefined;
          transform.year_end = yearEnd;
        } else if (n !== 1) return undefined;
        return { field: field.ref, transform };
      }
      case "DATEADD":
      case "PARALLELPERIOD": {
        const offset = integerOf(f.args[1] ?? null);
        const period = periodOf(f.args[2] ?? null);
        if (n !== 3 || offset === undefined || offset === 0 || period === undefined)
          return undefined;
        const kind = f.name === "DATEADD" ? "shift" : "parallel_period";
        return { field: field.ref, transform: { kind, period, offset } };
      }
      case "PREVIOUSYEAR":
      case "PREVIOUSQUARTER":
      case "PREVIOUSMONTH":
      case "PREVIOUSDAY":
      case "NEXTYEAR":
      case "NEXTQUARTER":
      case "NEXTMONTH":
      case "NEXTDAY": {
        if (n !== 1) return undefined;
        const period = PERIODS[f.name.replace(/^(PREVIOUS|NEXT)/, "")];
        if (period === undefined) return undefined;
        const offset = f.name.startsWith("PREVIOUS") ? -1 : 1;
        return { field: field.ref, transform: { kind: "parallel_period", period, offset } };
      }
      case "DATESINPERIOD": {
        // Only the trailing window that ends at the context's last date.
        const anchor = this.deref(arg(f.args[1] ?? null), env, depth);
        const count = integerOf(f.args[2] ?? null);
        const period = periodOf(f.args[3] ?? null);
        const anchored =
          anchor?.kind === "call" &&
          (anchor.name === "MAX" || anchor.name === "LASTDATE") &&
          anchor.args.length === 1 &&
          this.fieldOf(anchor.args[0] ?? null)?.ref === field.ref;
        if (n !== 4 || !anchored || count === undefined || count >= 0 || period === undefined)
          return undefined;
        return { field: field.ref, transform: { kind: "rolling", period, count: -count } };
      }
      default:
        return undefined;
    }
  }

  private modifier(f: DaxExpr, env: Env, depth: number): ContextModifier | undefined {
    if (f.kind === "call") {
      const keep = f.name === "ALLSELECTED";
      switch (f.name) {
        case "ALL":
        case "REMOVEFILTERS":
        case "ALLSELECTED":
        case "ALLNOBLANKROW": {
          if (f.name === "ALLNOBLANKROW") return undefined;
          const base = keep
            ? { op: "remove_filters" as const, keep_visual_selection: true }
            : { op: "remove_filters" as const };
          if (f.args.length === 0) return { ...base, scope: "all" };
          if (f.args.length === 1) {
            const table = this.tableOf(f.args[0] ?? null);
            if (table !== undefined) return { ...base, scope: "dataset", dataset: table.id };
          }
          const fields = f.args.map((x) => this.fieldOf(x)?.ref);
          if (fields.every((x) => x !== undefined))
            return { ...base, scope: "fields", fields: fields as FieldRef[] };
          return undefined;
        }
        case "ALLEXCEPT": {
          const table = this.tableOf(f.args[0] ?? null);
          const except = f.args.slice(1).map((x) => this.fieldOf(x)?.ref);
          if (table === undefined || except.length === 0 || except.some((x) => x === undefined))
            return undefined;
          return {
            op: "remove_filters",
            scope: "dataset_except",
            dataset: table.id,
            except: except as FieldRef[],
          };
        }
        case "USERELATIONSHIP": {
          const from = this.fieldOf(f.args[0] ?? null);
          const to = this.fieldOf(f.args[1] ?? null);
          if (from === undefined || to === undefined || f.args.length !== 2) return undefined;
          return { op: "use_relationship", from: from.ref, to: to.ref };
        }
        case "KEEPFILTERS": {
          if (f.args.length !== 1) return undefined;
          const predicate = this.filterPredicate(arg(f.args[0] ?? null), env, depth);
          return predicate === undefined
            ? undefined
            : { op: "set_filter", predicate, mode: "intersect" };
        }
        default:
          return undefined;
      }
    }
    const predicate = this.filterPredicate(f, env, depth);
    return predicate === undefined ? undefined : { op: "set_filter", predicate, mode: "replace" };
  }

  /** A boolean `CALCULATE` filter: comparisons of columns with values only. */
  private filterPredicate(f: DaxExpr, env: Env, depth: number): Predicate | undefined {
    const before = this.reasons.length;
    const predicate = this.p(f, "row", env, depth);
    const ok =
      this.reasons.length === before && !hasOpaque(predicate) && onlyColumnTests(predicate);
    this.reasons.length = before;
    return ok ? predicate : undefined;
  }

  // ── Predicates ────────────────────────────────────────────────────────────────────────────

  private p(
    e: DaxExpr,
    level: "metric" | "row",
    env: Env,
    depth: number,
    rowTable?: string,
  ): Predicate {
    const value = (x: DaxExpr) =>
      level === "metric" ? this.m(x, env, depth) : this.r(x, rowTable, env, depth);
    if (e.kind === "name") {
      const v = env.get(e.name.toLowerCase());
      if (v !== undefined && v.depth === depth)
        return this.p(v.expr, level, v.env, depth, rowTable);
    }
    if (e.kind === "unary" && e.op === "NOT")
      return { op: "not", arg: this.p(e.arg, level, env, depth, rowTable) };
    if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
      const op = e.op === "&&" ? "and" : "or";
      const args = [e.left, e.right].flatMap((x) => {
        const sub = this.p(x, level, env, depth, rowTable);
        return sub.op === op ? sub.args : [sub];
      });
      return { op, args };
    }
    if (e.kind === "binary" && e.op === "IN") return this.inPredicate(e, env, depth, rowTable);
    if (e.kind === "binary") {
      const cmp = COMPARATORS[e.op];
      if (cmp === undefined) return this.opaque(`operator ${e.op} in a condition`, e);
      const leftField = this.fieldOf(e.left, rowTable);
      const rightValue = this.valueOf(e.right, env, depth);
      if (leftField !== undefined && rightValue !== undefined) {
        return { op: "compare", field: leftField.ref, cmp, value: rightValue };
      }
      const rightField = this.fieldOf(e.right, rowTable);
      const leftValue = this.valueOf(e.left, env, depth);
      if (rightField !== undefined && leftValue !== undefined) {
        return { op: "compare", field: rightField.ref, cmp: FLIPPED[cmp], value: leftValue };
      }
      return { op: "compare_values", left: value(e.left), cmp, right: value(e.right) };
    }
    if (e.kind === "call") {
      if (e.name === "NOT" && e.args.length === 1) {
        return { op: "not", arg: this.p(arg(e.args[0] ?? null), level, env, depth, rowTable) };
      }
      if (e.name === "ISBLANK" && e.args.length === 1) {
        const field = this.fieldOf(e.args[0] ?? null, rowTable);
        if (field !== undefined && level === "row") return { op: "is_null", field: field.ref };
        return { op: "is_blank", arg: value(arg(e.args[0] ?? null)) };
      }
      if (
        (e.name === "CONTAINSSTRING" || e.name === "CONTAINSSTRINGEXACT") &&
        e.args.length === 2
      ) {
        const field = this.fieldOf(e.args[0] ?? null, rowTable);
        const text = e.args[1];
        if (field !== undefined && text?.kind === "string") {
          return {
            op: "text",
            field: field.ref,
            match: "contains",
            value: text.value,
            case_sensitive: e.name === "CONTAINSSTRINGEXACT",
          };
        }
      }
      if (e.name === "TRUE" && e.args.length === 0) {
        return {
          op: "compare_values",
          left: { op: "literal", value: true },
          cmp: "eq",
          right: { op: "literal", value: true },
        };
      }
    }
    return this.opaque(`condition ${describe(e)} is not mapped`, e);
  }

  private inPredicate(
    e: DaxExpr & { kind: "binary" },
    env: Env,
    depth: number,
    rowTable?: string,
  ): Predicate {
    const field = this.fieldOf(e.left, rowTable);
    if (
      field !== undefined &&
      e.right.kind === "table_constructor" &&
      e.right.rows.every((r) => r.length === 1)
    ) {
      const values = e.right.rows.map((r) => this.valueOf(r[0] as DaxExpr, env, depth));
      if (values.every((v) => v !== undefined))
        return { op: "in", field: field.ref, values: values as ValueNode[] };
    }
    return this.opaque("IN with something other than a list of values", e);
  }

  /** A literal, or the current user's identity. */
  private valueOf(e: DaxExpr, env: Env, depth: number): ValueNode | undefined {
    switch (e.kind) {
      case "number":
      case "string":
      case "boolean":
        return { op: "literal", value: e.value };
      case "date":
        return { op: "literal", value: e.value, datatype: "date" };
      case "unary":
        if (e.op === "-" && e.arg.kind === "number") return { op: "literal", value: -e.arg.value };
        return undefined;
      case "name": {
        const v = env.get(e.name.toLowerCase());
        return v !== undefined && v.depth === depth
          ? this.valueOf(v.expr, v.env, depth)
          : undefined;
      }
      case "call":
        if (e.args.length !== 0) {
          if (e.name === "DATE" && e.args.length === 3) {
            const [y, m, d] = e.args.map((x) => integerOf(x));
            if (y !== undefined && m !== undefined && d !== undefined) {
              const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
              return { op: "literal", value: iso, datatype: "date" };
            }
          }
          return undefined;
        }
        if (e.name === "USERPRINCIPALNAME") return { op: "current_user", attribute: "email" };
        if (e.name === "USERNAME") return { op: "current_user", attribute: "username" };
        if (e.name === "BLANK") return { op: "literal", value: null };
        if (e.name === "TRUE" || e.name === "FALSE")
          return { op: "literal", value: e.name === "TRUE" };
        return undefined;
      default:
        return undefined;
    }
  }

  // ── Row level ─────────────────────────────────────────────────────────────────────────────

  private r(e: DaxExpr, rowTable: string | undefined, env: Env, depth = 0): RowExpr {
    switch (e.kind) {
      case "number":
      case "string":
      case "boolean":
        return { op: "literal", value: e.value };
      case "date":
        return { op: "literal", value: e.value, datatype: "date" };
      case "column": {
        const field = this.fieldOf(e, rowTable);
        if (field !== undefined) return { op: "field", field: field.ref };
        if (this.scope.measure(e.name) !== undefined) {
          return this.opaque("a measure inside a row expression (context transition)", e);
        }
        return this.opaque(`unknown column ${describe(e)}`, e);
      }
      case "name": {
        const v = env.get(e.name.toLowerCase());
        if (v === undefined) return this.opaque(`unknown name ${e.name}`, e);
        if (v.depth !== depth)
          return this.opaque(`variable ${e.name} is used in a different filter context`, e);
        return this.r(v.expr, rowTable, v.env, depth);
      }
      case "var":
        return this.r(e.body, rowTable, this.bind(e, env, depth), depth);
      case "unary":
        if (e.op === "-") return { op: "negate", arg: this.r(e.arg, rowTable, env, depth) };
        if (e.op === "+") return this.r(e.arg, rowTable, env, depth);
        return this.opaque("NOT outside a condition", e);
      case "binary": {
        const l = () => this.r(e.left, rowTable, env, depth);
        const rr = () => this.r(e.right, rowTable, env, depth);
        if (e.op === "+") return { op: "add", args: [l(), rr()] };
        if (e.op === "-") return { op: "subtract", args: [l(), rr()] };
        if (e.op === "*") return { op: "multiply", args: [l(), rr()] };
        if (e.op === "/")
          return { op: "divide", numerator: l(), denominator: rr(), on_zero: "error" };
        if (e.op === "^") return { op: "function", name: "power", args: [l(), rr()] };
        return this.opaque(`operator ${e.op} gives a text or true/false value`, e);
      }
      case "call": {
        const scalar = SCALARS[e.name];
        if (scalar !== undefined) {
          return {
            op: "function",
            name: scalar,
            args: e.args.map((x) => this.r(arg(x), rowTable, env, depth)),
          };
        }
        if (e.name === "BLANK" && e.args.length === 0) return { op: "literal", value: null };
        if (e.name === "RELATED" && e.args.length === 1) {
          const field = this.fieldOf(e.args[0] ?? null);
          if (field !== undefined) return { op: "field", field: field.ref };
        }
        if (e.name === "DIVIDE" && (e.args.length === 2 || isBlankCall(e.args[2]))) {
          return {
            op: "divide",
            numerator: this.r(arg(e.args[0] ?? null), rowTable, env, depth),
            denominator: this.r(arg(e.args[1] ?? null), rowTable, env, depth),
            on_zero: "null",
          };
        }
        if ((e.name === "IF" || e.name === "IF.EAGER") && e.args.length >= 2) {
          const out: RowExpr = {
            op: "if",
            condition: this.p(arg(e.args[0] ?? null), "row", env, depth, rowTable),
            when_true: this.r(arg(e.args[1] ?? null), rowTable, env, depth),
          };
          return e.args[2] == null
            ? out
            : { ...out, when_false: this.r(e.args[2], rowTable, env, depth) };
        }
        return this.opaque(`DAX function ${e.name} is not mapped in a row expression`, e);
      }
      default:
        return this.opaque(`${e.kind} is not a scalar value`, e);
    }
  }

  // ── Name resolution ───────────────────────────────────────────────────────────────────────

  private tableOf(e: DaxExpr | null): { id: string; name: string } | undefined {
    if (e === null || (e.kind !== "table" && e.kind !== "name")) return undefined;
    const id = this.scope.table(e.name);
    return id === undefined ? undefined : { id, name: e.name };
  }

  private columnOf(table: string, name: string): FieldRef | undefined {
    return this.scope.column(table, name);
  }

  /** A column reference: `'T'[C]`, or `[C]` in the row context of `rowTable`. */
  private fieldOf(
    e: DaxExpr | null,
    rowTable?: string,
  ): { ref: FieldRef; dataset: string } | undefined {
    if (e === null || e.kind !== "column") return undefined;
    const table = e.table ?? rowTable;
    if (table === undefined) return undefined;
    const ref = this.scope.column(table, e.name);
    const dataset = this.scope.table(table);
    return ref === undefined || dataset === undefined ? undefined : { ref, dataset };
  }

  private opaque(reason: string, e: DaxExpr | null): OpaqueNode {
    this.reasons.push(reason);
    return e === null ? { op: "opaque", reason } : { op: "opaque", reason, fragment: describe(e) };
  }
}

/**
 * DAX `DISTINCTCOUNT` counts BLANK as one more value; IR `count_distinct` skips empty values.
 * So: distinct non-empty values, plus one when any row is empty.
 */
export function distinctCountWithBlank(dataset: string, field: FieldRef): MetricExpr {
  return {
    op: "add",
    args: [
      { op: "aggregate", agg: "count_distinct", dataset, expr: { op: "field", field } },
      {
        op: "if",
        condition: {
          op: "compare_values",
          left: { op: "aggregate", agg: "count_rows", dataset, filter: { op: "is_null", field } },
          cmp: "gt",
          right: { op: "literal", value: 0 },
        },
        when_true: { op: "literal", value: 1 },
        when_false: { op: "literal", value: 0 },
      },
    ],
  };
}

function arg(e: DaxExpr | null | undefined): DaxExpr {
  return e ?? { kind: "call", name: "BLANK", args: [], start: 0, end: 0 };
}

function isBlankCall(e: DaxExpr | null | undefined): boolean {
  return e != null && e.kind === "call" && e.name === "BLANK" && e.args.length === 0;
}

function integerOf(e: DaxExpr | null | undefined): number | undefined {
  if (e == null) return undefined;
  if (e.kind === "number" && Number.isInteger(e.value)) return e.value;
  if (
    e.kind === "unary" &&
    e.op === "-" &&
    e.arg.kind === "number" &&
    Number.isInteger(e.arg.value)
  ) {
    return -e.arg.value;
  }
  return undefined;
}

function periodOf(e: DaxExpr | null | undefined): TimePeriod | undefined {
  return e?.kind === "name" ? PERIODS[e.name.toUpperCase()] : undefined;
}

/** `"06-30"` or `"6/30"` → `06-30`. */
function yearEndOf(e: DaxExpr | null): string | undefined {
  if (e?.kind !== "string") return undefined;
  const m = /^(\d{1,2})[-/](\d{1,2})$/.exec(e.value.trim());
  if (!m) return undefined;
  const mm = Number(m[1]);
  const dd = Number(m[2]);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return undefined;
  return `${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function hasOpaque(node: unknown): boolean {
  return JSON.stringify(node).includes('"op":"opaque"');
}

/** True when every leaf compares a column with values (a valid `CALCULATE` boolean filter). */
function onlyColumnTests(p: Predicate): boolean {
  switch (p.op) {
    case "and":
    case "or":
      return p.args.every(onlyColumnTests);
    case "not":
      return onlyColumnTests(p.arg);
    case "compare_values":
    case "is_blank":
    case "opaque":
      return false;
    default:
      return true;
  }
}

/** A short, single-line rendering of an expression for reasons and fragments. */
export function describe(e: DaxExpr): string {
  switch (e.kind) {
    case "number":
      return e.text;
    case "string":
      return JSON.stringify(e.value);
    case "boolean":
      return e.value ? "TRUE" : "FALSE";
    case "date":
      return `dt"${e.value}"`;
    case "table":
      return `'${e.name}'`;
    case "name":
      return e.name;
    case "column":
      return e.table === undefined ? `[${e.name}]` : `'${e.table}'[${e.name}]`;
    case "call":
      return `${e.name}(${e.args.map((a) => (a === null ? "" : describe(a))).join(", ")})`;
    case "binary":
      return `${describe(e.left)} ${e.op} ${describe(e.right)}`;
    case "unary":
      return e.op === "NOT" ? `NOT ${describe(e.arg)}` : `${e.op}${describe(e.arg)}`;
    case "var":
      return `VAR … RETURN ${describe(e.body)}`;
    case "table_constructor":
      return `{${e.rows.map((r) => r.map(describe).join(", ")).join("; ")}}`;
    case "tuple":
      return `(${e.items.map(describe).join(", ")})`;
  }
}
