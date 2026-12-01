/**
 * Tableau calculation AST → IR (docs/plans/platforms.md §11). Best effort: anything not listed
 * becomes an `opaque` node with a reason in `reasons`, and the formula stays in `expressions[]`.
 */
import type {
  Aggregation,
  Comparator,
  FieldRef,
  IrExpr,
  LiteralNode,
  MetricExpr,
  Predicate,
  RowExpr,
  ScalarFunction,
  ValueNode,
} from "@s2ac/core";
import type { CalcExpr } from "./ast.ts";

/** What a `[reference]` in a formula points at. */
export type Resolved =
  | { kind: "field"; ref: FieldRef }
  | { kind: "metric"; id: string }
  | { kind: "parameter"; id: string };

export interface CalcScope {
  /** `scope` is `Parameters` for `[Parameters].[P]`, or a table name for `[T].[F]`. */
  resolve(name: string, scope?: string): Resolved | undefined;
}

const AGGREGATIONS: Record<string, Aggregation> = {
  SUM: "sum",
  AVG: "avg",
  MIN: "min",
  MAX: "max",
  COUNT: "count",
  COUNTD: "count_distinct",
  MEDIAN: "median",
  PERCENTILE: "percentile",
  STDEV: "stddev_samp",
  STDEVP: "stddev_pop",
  VAR: "var_samp",
  VARP: "var_pop",
};

/** Aggregations the IR has no node for. */
const OTHER_AGGREGATES = new Set([
  "ATTR",
  "COLLECT",
  "CORR",
  "COVAR",
  "COVARP",
  "KURTOSIS",
  "SKEWNESS",
  "MODE",
]);

const TABLE_CALCS =
  /^(RUNNING_\w+|WINDOW_\w+|LOOKUP|PREVIOUS_VALUE|RANK\w*|INDEX|FIRST|LAST|SIZE|TOTAL|SCRIPT_\w+|MODEL_\w+)$/;

const SCALARS: Record<string, ScalarFunction> = {
  ABS: "abs",
  CEILING: "ceiling",
  FLOOR: "floor",
  EXP: "exp",
  LN: "ln",
  POWER: "power",
  ROUND: "round",
  SIGN: "sign",
  SQRT: "sqrt",
};

const COMPARATORS: Record<string, Comparator> = {
  "=": "eq",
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

/** Functions that return a boolean, mapped as predicates. */
const BOOLEAN_CALLS = new Set(["ISNULL", "CONTAINS", "STARTSWITH", "ENDSWITH", "ISMEMBEROF"]);

/** Functions whose value depends on who is looking: they make a filter dynamic. */
export const USER_FUNCTIONS =
  /\b(USERNAME|FULLNAME|USERDOMAIN|ISMEMBEROF|ISFULLNAME|ISUSERNAME|USERATTRIBUTE\w*)\s*\(/i;

export class CalcToIr {
  readonly reasons: string[] = [];
  constructor(private readonly scope: CalcScope) {}

  /** True when the expression aggregates (so it is a metric, not a row-level field). */
  isAggregate(e: CalcExpr): boolean {
    switch (e.kind) {
      case "call":
        if (e.name in AGGREGATIONS || OTHER_AGGREGATES.has(e.name) || TABLE_CALCS.test(e.name)) {
          // `MIN(a, b)` and `MAX(a, b)` are scalar.
          if ((e.name === "MIN" || e.name === "MAX") && e.args.length === 2) break;
          return true;
        }
        break;
      case "lod":
        return true;
      case "ref":
        return this.scope.resolve(e.name, e.scope)?.kind === "metric";
    }
    return children(e).some((c) => this.isAggregate(c));
  }

  // ── Metric level ──────────────────────────────────────────────────────────────────────────

  metric(e: CalcExpr): MetricExpr {
    switch (e.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "date":
        return literal(e);
      case "ref": {
        const r = this.scope.resolve(e.name, e.scope);
        if (r?.kind === "metric") return { op: "metric", metric: r.id };
        if (r?.kind === "parameter") return { op: "parameter", parameter: r.id };
        return this.opaque(
          r === undefined ? `unknown field [${e.name}]` : `[${e.name}] is not aggregated`,
        );
      }
      case "unary":
        if (e.op === "-") return { op: "negate", arg: this.metric(e.arg) };
        return this.boolean(this.metricPredicate(e));
      case "binary":
        return this.arithmetic(e, (x) => this.metric(x)) ?? this.boolean(this.metricPredicate(e));
      case "if":
      case "case":
        return this.conditional(
          e,
          (x) => this.metric(x),
          (x) => this.metricPredicate(x),
        );
      case "lod":
        return this.lod(e);
      case "in":
        return this.boolean(this.metricPredicate(e));
      case "call":
        return this.metricCall(e);
    }
  }

  private metricCall(e: Extract<CalcExpr, { kind: "call" }>): MetricExpr {
    if (TABLE_CALCS.test(e.name)) {
      return this.opaque(`${e.name} is a table calculation: its result depends on the view`);
    }
    const agg = AGGREGATIONS[e.name];
    if (agg !== undefined && !((e.name === "MIN" || e.name === "MAX") && e.args.length === 2)) {
      return this.aggregate(e, agg);
    }
    const shared = this.functionCall(
      e,
      (x) => this.metric(x),
      (x) => this.metricPredicate(x),
    );
    return shared ?? this.opaque(`Tableau function ${e.name} is not mapped`);
  }

  private aggregate(e: Extract<CalcExpr, { kind: "call" }>, agg: Aggregation): MetricExpr {
    let arg = e.args[0];
    if (arg === undefined) return this.opaque(`${e.name} needs an argument`);
    if (this.isAggregate(arg)) return this.opaque(`${e.name} of an aggregate or LOD expression`);
    // `SUM(IF c THEN x END)`: an aggregate over the rows where `c` holds.
    let filter: Predicate | undefined;
    if (arg.kind === "if" && arg.branches.length === 1 && arg.else === undefined) {
      filter = this.rowPredicate((arg.branches[0] as { when: CalcExpr }).when);
      arg = (arg.branches[0] as { result: CalcExpr }).result;
    }
    const expr = this.row(arg);
    const dataset = firstDataset(expr) ?? (filter === undefined ? undefined : firstDataset(filter));
    if (dataset === undefined) return this.opaque(`${e.name} over no field`);
    const out: MetricExpr = { op: "aggregate", agg, dataset, expr };
    if (filter !== undefined) out.filter = filter;
    if (agg === "percentile") {
      const p = e.args[1];
      if (p?.kind !== "number") return this.opaque("PERCENTILE with a computed fraction");
      out.p = p.value;
    }
    return out;
  }

  private lod(e: Extract<CalcExpr, { kind: "lod" }>): MetricExpr {
    const fields: FieldRef[] = [];
    for (const d of e.dims) {
      const r = d.kind === "ref" ? this.scope.resolve(d.name, d.scope) : undefined;
      if (r?.kind !== "field") return this.opaque("an LOD dimension that is not a field");
      fields.push(r.ref);
    }
    const grain: MetricExpr = { op: "at_grain", mode: e.mode, fields, of: this.metric(e.expr) };
    // FIXED ignores every dimension filter that is not a context filter.
    return e.mode === "fixed"
      ? { op: "in_context", modifiers: [{ op: "remove_filters", scope: "all" }], of: grain }
      : grain;
  }

  private metricPredicate(e: CalcExpr): Predicate {
    return this.predicate(e, (x) => this.metric(x));
  }

  // ── Row level ─────────────────────────────────────────────────────────────────────────────

  row(e: CalcExpr): RowExpr {
    switch (e.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "date":
        return literal(e);
      case "ref": {
        const r = this.scope.resolve(e.name, e.scope);
        if (r?.kind === "field") return { op: "field", field: r.ref };
        if (r?.kind === "parameter") return { op: "parameter", parameter: r.id };
        return this.opaque(
          r === undefined ? `unknown field [${e.name}]` : `[${e.name}] is an aggregate`,
        );
      }
      case "unary":
        if (e.op === "-") return { op: "negate", arg: this.row(e.arg) };
        return this.boolean(this.rowPredicate(e));
      case "binary":
        return this.arithmetic(e, (x) => this.row(x)) ?? this.boolean(this.rowPredicate(e));
      case "if":
      case "case":
        return this.conditional(
          e,
          (x) => this.row(x),
          (x) => this.rowPredicate(x),
        );
      case "lod":
        return this.opaque("an LOD expression inside a row-level calculation");
      case "in":
        return this.boolean(this.rowPredicate(e));
      case "call": {
        if (BOOLEAN_CALLS.has(e.name)) return this.boolean(this.rowPredicate(e));
        if (e.name === "USERNAME") return { op: "current_user", attribute: "username" };
        if (e.name === "FULLNAME" || e.name === "USERDOMAIN") {
          return { op: "current_user", attribute: "custom", name: e.name.toLowerCase() };
        }
        if (this.isAggregate(e)) return this.opaque(`${e.name} inside a row-level calculation`);
        const shared = this.functionCall(
          e,
          (x) => this.row(x),
          (x) => this.rowPredicate(x),
        );
        return shared ?? this.opaque(`Tableau function ${e.name} is not mapped`);
      }
    }
  }

  rowPredicate(e: CalcExpr): Predicate {
    return this.predicate(e, (x) => this.row(x));
  }

  // ── Shared ────────────────────────────────────────────────────────────────────────────────

  private arithmetic<N extends IrExpr>(
    e: Extract<CalcExpr, { kind: "binary" }>,
    map: (x: CalcExpr) => N,
  ): N | undefined {
    const ops = { "+": "add", "-": "subtract", "*": "multiply" } as const;
    if (e.op in ops) {
      const op = ops[e.op as keyof typeof ops];
      // Flatten `a + b + c` into one node.
      const args = [e.left, e.right].flatMap((x) =>
        x.kind === "binary" && x.op === e.op && op !== "subtract" ? [x.left, x.right] : [x],
      );
      return { op, args: args.map(map) } as unknown as N;
    }
    if (e.op === "/") {
      // Tableau returns null when dividing by zero.
      return {
        op: "divide",
        numerator: map(e.left),
        denominator: map(e.right),
        on_zero: "null",
      } as unknown as N;
    }
    if (e.op === "%")
      return { op: "function", name: "mod", args: [map(e.left), map(e.right)] } as unknown as N;
    if (e.op === "^")
      return { op: "function", name: "power", args: [map(e.left), map(e.right)] } as unknown as N;
    return undefined;
  }

  private conditional<N extends IrExpr>(
    e: Extract<CalcExpr, { kind: "if" | "case" }>,
    map: (x: CalcExpr) => N,
    when: (x: CalcExpr) => Predicate,
  ): N {
    const branches =
      e.kind === "if"
        ? e.branches.map((b) => ({ condition: when(b.when), result: b.result }))
        : e.whens.map((w) => ({
            condition: when({
              kind: "binary",
              op: "=",
              left: e.subject,
              right: w.value,
              start: w.value.start,
              end: w.value.end,
            }),
            result: w.result,
          }));
    let out: N | undefined = e.else === undefined ? undefined : map(e.else);
    for (const b of [...branches].reverse()) {
      const node = { op: "if", condition: b.condition, when_true: map(b.result) } as Record<
        string,
        unknown
      >;
      if (out !== undefined) node["when_false"] = out;
      out = node as unknown as N;
    }
    return out as N;
  }

  /** Functions that work the same at row and metric level. */
  private functionCall<N extends IrExpr>(
    e: Extract<CalcExpr, { kind: "call" }>,
    map: (x: CalcExpr) => N,
    when: (x: CalcExpr) => Predicate,
  ): N | undefined {
    const fn = (name: ScalarFunction, args: CalcExpr[]) =>
      ({ op: "function", name, args: args.map(map) }) as unknown as N;
    const scalar = SCALARS[e.name];
    if (scalar !== undefined) return fn(scalar, e.args);
    switch (e.name) {
      case "LOG":
        return e.args.length === 1 ? fn("log10", e.args) : undefined;
      case "MIN":
      case "MAX":
        return e.args.length === 2 ? fn(e.name === "MIN" ? "min_of" : "max_of", e.args) : undefined;
      case "ZN":
        return e.args.length === 1
          ? ({
              op: "function",
              name: "coalesce",
              args: [map(e.args[0] as CalcExpr), { op: "literal", value: 0 }],
            } as unknown as N)
          : undefined;
      case "IFNULL":
        return e.args.length === 2 ? fn("coalesce", e.args) : undefined;
      case "IIF": {
        const [c, t, f] = e.args;
        if (c === undefined || t === undefined) return undefined;
        const node = { op: "if", condition: when(c), when_true: map(t) } as Record<string, unknown>;
        if (f !== undefined) node["when_false"] = map(f);
        return node as unknown as N;
      }
    }
    return undefined;
  }

  private predicate(e: CalcExpr, map: (x: CalcExpr) => IrExpr): Predicate {
    switch (e.kind) {
      case "binary": {
        if (e.op === "AND" || e.op === "OR") {
          const op = e.op === "AND" ? "and" : "or";
          const args = [e.left, e.right].flatMap((x) => {
            const p = this.predicate(x, map);
            return p.op === op ? (p as { args: Predicate[] }).args : [p];
          });
          return { op, args };
        }
        const cmp = COMPARATORS[e.op];
        if (cmp === undefined) break;
        const left = this.fieldOf(e.left);
        const right = this.valueOf(e.right);
        if (left !== undefined && right !== undefined)
          return { op: "compare", field: left, cmp, value: right };
        const rField = this.fieldOf(e.right);
        const lValue = this.valueOf(e.left);
        if (rField !== undefined && lValue !== undefined) {
          return { op: "compare", field: rField, cmp: FLIPPED[cmp], value: lValue };
        }
        return { op: "compare_values", left: map(e.left), cmp, right: map(e.right) };
      }
      case "unary":
        if (e.op === "NOT") return { op: "not", arg: this.predicate(e.arg, map) };
        break;
      case "in": {
        const field = this.fieldOf(e.arg);
        const values = e.values.map((v) => this.valueOf(v));
        if (field !== undefined && values.every((v) => v !== undefined)) {
          return { op: "in", field, values: values as ValueNode[] };
        }
        return this.opaque("IN over a computed value");
      }
      case "ref": {
        const field = this.fieldOf(e);
        if (field !== undefined)
          return { op: "compare", field, cmp: "eq", value: { op: "literal", value: true } };
        break;
      }
      case "boolean":
        return {
          op: "compare_values",
          left: literal(e),
          cmp: "eq",
          right: { op: "literal", value: true },
        };
      case "call": {
        const field = e.args[0] === undefined ? undefined : this.fieldOf(e.args[0]);
        if (e.name === "ISNULL" && field !== undefined) return { op: "is_null", field };
        const match = {
          CONTAINS: "contains",
          STARTSWITH: "starts_with",
          ENDSWITH: "ends_with",
        } as const;
        const second = e.args[1];
        if (e.name in match && field !== undefined && second?.kind === "string") {
          return {
            op: "text",
            field,
            match: match[e.name as keyof typeof match],
            value: second.value,
            case_sensitive: true,
          };
        }
        if (e.name === "ISMEMBEROF")
          return this.opaque("ISMEMBEROF: group membership on the Tableau site");
        break;
      }
    }
    return this.opaque("condition is not mapped");
  }

  private fieldOf(e: CalcExpr): FieldRef | undefined {
    if (e.kind !== "ref") return undefined;
    const r = this.scope.resolve(e.name, e.scope);
    return r?.kind === "field" ? r.ref : undefined;
  }

  private valueOf(e: CalcExpr): ValueNode | undefined {
    switch (e.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "date":
        return literal(e);
      case "unary":
        return e.op === "-" && e.arg.kind === "number"
          ? { op: "literal", value: -e.arg.value }
          : undefined;
      case "ref": {
        const r = this.scope.resolve(e.name, e.scope);
        return r?.kind === "parameter" ? { op: "parameter", parameter: r.id } : undefined;
      }
      case "call":
        if (e.name === "USERNAME" && e.args.length === 0)
          return { op: "current_user", attribute: "username" };
        if ((e.name === "FULLNAME" || e.name === "USERDOMAIN") && e.args.length === 0) {
          return { op: "current_user", attribute: "custom", name: e.name.toLowerCase() };
        }
        return undefined;
    }
    return undefined;
  }

  /** A condition used as a value: true or false (`[Region Manager] = USERNAME()`). */
  private boolean<N extends IrExpr>(condition: Predicate): N {
    return {
      op: "if",
      condition,
      when_true: { op: "literal", value: true },
      when_false: { op: "literal", value: false },
    } as unknown as N;
  }

  private opaque(reason: string): { op: "opaque"; reason: string } {
    this.reasons.push(reason);
    return { op: "opaque", reason };
  }
}

function literal(
  e: Extract<CalcExpr, { kind: "number" | "string" | "boolean" | "null" | "date" }>,
): LiteralNode {
  if (e.kind === "null") return { op: "literal", value: null };
  if (e.kind === "date") {
    return {
      op: "literal",
      value: e.value,
      datatype: /\d[ T]\d/.test(e.value) ? "datetime" : "date",
    };
  }
  return { op: "literal", value: e.value };
}

function children(e: CalcExpr): CalcExpr[] {
  switch (e.kind) {
    case "call":
      return e.args;
    case "unary":
      return [e.arg];
    case "binary":
      return [e.left, e.right];
    case "in":
      return [e.arg, ...e.values];
    case "if":
      return [...e.branches.flatMap((b) => [b.when, b.result]), ...(e.else ? [e.else] : [])];
    case "case":
      return [
        e.subject,
        ...e.whens.flatMap((w) => [w.value, w.result]),
        ...(e.else ? [e.else] : []),
      ];
    default:
      return [];
  }
}

/** The dataset of the first field an IR tree mentions. */
export function firstDataset(node: unknown): string | undefined {
  if (node === null || typeof node !== "object") return undefined;
  const n = node as Record<string, unknown>;
  if (typeof n["field"] === "string") return n["field"].split(".")[0];
  for (const v of Object.values(n)) {
    const found = Array.isArray(v)
      ? v.map(firstDataset).find((x) => x !== undefined)
      : firstDataset(v);
    if (found !== undefined) return found;
  }
  return undefined;
}
