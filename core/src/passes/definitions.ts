/**
 * Definitions pass: gives every metric a plain-English `definition_en`. The author's description
 * wins; otherwise a deterministic template is rendered from the IR (ADR-3, ADR-6). The IR stays
 * the objective definition; this text is for people and for agents' first read.
 */
import { parseFieldRef } from "../ids.ts";
import {
  type Aggregation,
  type Comparator,
  type ContextModifier,
  type IrExpr,
  irStatus,
  type MetricExpr,
  type Predicate,
  type TimePeriod,
  type TimeTransform,
  type ValueNode,
} from "../ir.ts";
import type { ExpressionDialect, Metric, SemanticModel } from "../model.ts";

const DIALECT_LABEL: Record<ExpressionDialect, string> = {
  dax: "DAX",
  m: "Power Query (M)",
  tableau: "Tableau calculation",
  mbql: "MBQL",
  lookml: "LookML",
  sql: "SQL",
  mongodb: "MongoDB",
  other: "source",
};

const AGG_PHRASE: Record<Aggregation, string> = {
  sum: "Sum of",
  avg: "Average of",
  min: "Minimum of",
  max: "Maximum of",
  count: "Number of non-empty",
  count_rows: "Number of rows",
  count_distinct: "Number of distinct",
  median: "Median of",
  percentile: "Percentile of",
  stddev_samp: "Sample standard deviation of",
  stddev_pop: "Population standard deviation of",
  var_samp: "Sample variance of",
  var_pop: "Population variance of",
};

const ITERATE_PHRASE: Partial<Record<Aggregation, string>> = {
  sum: "summed",
  avg: "averaged",
  min: "taking the minimum",
  max: "taking the maximum",
  median: "taking the median",
};

const CMP: Record<Comparator, string> = { eq: "=", ne: "≠", lt: "<", lte: "≤", gt: ">", gte: "≥" };

const PERIOD_WORD: Record<TimePeriod, string> = {
  day: "day",
  week: "week",
  month: "month",
  quarter: "quarter",
  year: "year",
};

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

export function definitions(model: SemanticModel): SemanticModel {
  const names = new Names(model);
  const metrics = model.metrics.map((m): Metric => {
    const description = m.description?.trim();
    if (description) return { ...m, definition_en: description, definition_source: "author" };
    return { ...m, definition_en: templateDefinition(m, names), definition_source: "template" };
  });
  return { ...model, metrics };
}

/** The template sentence for one metric. Exported for tests and other renderers. */
export function templateDefinition(metric: Metric, names: Names): string {
  const dialect = DIALECT_LABEL[metric.expressions[0]?.dialect ?? "other"];
  const status = irStatus(metric.ir);
  if (status === "opaque") {
    return `Defined by a ${dialect} expression that could not be translated; see the original expression.`;
  }
  const text = sentence(new Renderer(names).metric(metric.ir, false));
  return status === "partial"
    ? `${text} Part of it could not be translated; see the original ${dialect} expression.`
    : text;
}

/** A metric expression as an English phrase (no trailing period), e.g. for a chart's value. */
export function describeMetricExpr(expr: MetricExpr, names: Names): string {
  return new Renderer(names).metric(expr, false);
}

/** A predicate as an English phrase; field names are qualified with their dataset. */
export function describePredicate(predicate: Predicate, names: Names): string {
  return new Renderer(names).predicate(predicate);
}

/** Display names for IDs. */
export class Names {
  readonly #datasets = new Map<string, string>();
  readonly #fields = new Map<string, string>();
  readonly #metrics = new Map<string, string>();
  readonly #parameters = new Map<string, string>();

  constructor(model: SemanticModel) {
    for (const d of model.datasets) {
      this.#datasets.set(d.id, d.name);
      for (const f of d.fields) this.#fields.set(`${d.id}.${f.id}`, f.name);
    }
    for (const m of model.metrics) this.#metrics.set(m.id, m.name);
    for (const p of model.parameters) this.#parameters.set(p.id, p.name);
  }

  dataset(id: string): string {
    return this.#datasets.get(id) ?? id;
  }

  /** `Field` when it belongs to `scope`, else `Field (Dataset)`. */
  field(ref: string, scope?: string): string {
    const parsed = parseFieldRef(ref);
    const name = this.#fields.get(ref) ?? parsed?.field ?? ref;
    if (parsed === undefined || parsed.dataset === scope) return name;
    return `${name} (${this.dataset(parsed.dataset)})`;
  }

  metric(id: string): string {
    return `"${this.#metrics.get(id) ?? id}"`;
  }

  parameter(id: string): string {
    return `parameter "${this.#parameters.get(id) ?? id}"`;
  }
}

class Renderer {
  constructor(readonly names: Names) {}

  /** `nested` wraps compound phrases in parentheses so precedence stays readable. */
  metric(node: MetricExpr, nested: boolean): string {
    const wrap = (s: string) => (nested ? `(${s})` : s);
    switch (node.op) {
      case "aggregate": {
        const n = this.names;
        const scope = node.dataset;
        let s: string;
        if (node.agg === "count_rows") s = `Number of rows in ${n.dataset(scope)}`;
        else {
          const what = node.expr === undefined ? "?" : this.row(node.expr, scope, false);
          const head =
            node.agg === "percentile"
              ? `${ordinal(Math.round((node.p ?? 0) * 100))} percentile of`
              : AGG_PHRASE[node.agg];
          const tail = node.agg === "count_distinct" || node.agg === "count" ? " values" : "";
          s = `${head} ${what}${tail} in ${n.dataset(scope)}`;
        }
        if (node.filter !== undefined)
          s += `, counting only rows where ${this.predicate(node.filter, scope)}`;
        return wrap(s);
      }
      case "metric":
        return this.names.metric(node.metric);
      case "selected_metric":
        return "the selected measure";
      case "literal":
      case "parameter":
        return this.value(node);
      case "add":
      case "subtract":
      case "multiply": {
        const word = { add: " plus ", subtract: " minus ", multiply: " times " }[node.op];
        return wrap(node.args.map((a) => this.metric(a, true)).join(word));
      }
      case "divide":
        return wrap(
          `${this.metric(node.numerator, true)} divided by ${this.metric(node.denominator, true)}`,
        );
      case "negate":
        return `minus ${this.metric(node.arg, true)}`;
      case "function":
        return this.fn(
          node.name,
          node.args.map((a) => this.metric(a, true)),
        );
      case "if": {
        const otherwise =
          node.when_false === undefined ? "empty" : this.metric(node.when_false, true);
        return wrap(
          `if ${this.predicate(node.condition)} then ${this.metric(node.when_true, true)}, otherwise ${otherwise}`,
        );
      }
      case "in_context": {
        const mods = node.modifiers.map((m) => this.modifier(m)).join(", ");
        if (mods === "") return this.metric(node.of, nested);
        return wrap(`${this.metric(node.of, true)} ${mods}`);
      }
      case "time":
        return wrap(
          `${this.metric(node.of, true)} ${this.time(node.transform)} (by ${this.names.field(node.time_field)})`,
        );
      case "iterate": {
        const per = node.over.map((f) => this.names.field(f)).join(", ");
        const how = ITERATE_PHRASE[node.agg] ?? `aggregated with ${node.agg}`;
        return wrap(`${this.metric(node.of, true)} computed per ${per}, then ${how}`);
      }
      case "at_grain": {
        const fields = node.fields.map((f) => this.names.field(f)).join(", ");
        const of = this.metric(node.of, true);
        if (node.mode === "fixed") {
          return wrap(
            fields === "" ? `${of} over all data` : `${of} computed at the level of ${fields}`,
          );
        }
        return wrap(
          node.mode === "include"
            ? `${of} computed per ${fields} in addition to the question's grouping`
            : `${of} computed without grouping by ${fields}`,
        );
      }
      case "opaque":
        return "an untranslated part";
    }
  }

  row(node: IrExpr, scope: string, nested: boolean): string {
    const wrap = (s: string) => (nested ? `(${s})` : s);
    switch (node.op) {
      case "field":
        return this.names.field(node.field, scope);
      case "literal":
      case "parameter":
      case "current_user":
        return this.value(node);
      case "add":
      case "subtract":
      case "multiply": {
        const sym = { add: " + ", subtract: " − ", multiply: " × " }[node.op];
        return wrap(node.args.map((a) => this.row(a, scope, true)).join(sym));
      }
      case "divide":
        return wrap(
          `${this.row(node.numerator, scope, true)} ÷ ${this.row(node.denominator, scope, true)}`,
        );
      case "negate":
        return `−${this.row(node.arg, scope, true)}`;
      case "function":
        return this.fn(
          node.name,
          node.args.map((a) => this.row(a, scope, true)),
        );
      case "if": {
        const otherwise =
          node.when_false === undefined ? "empty" : this.row(node.when_false, scope, true);
        return wrap(
          `if ${this.predicate(node.condition, scope)} then ${this.row(node.when_true, scope, true)}, otherwise ${otherwise}`,
        );
      }
      case "opaque":
        return "an untranslated part";
      default:
        // A metric-level node where a row-level one belongs; validation reports it.
        return this.metric(node, nested);
    }
  }

  fn(name: string, args: string[]): string {
    const [a = "?", b] = args;
    switch (name) {
      case "round":
        return b === undefined ? `${a} rounded` : `${a} rounded to ${b} decimals`;
      case "abs":
        return `the absolute value of ${a}`;
      case "coalesce":
        return `the first non-empty of ${args.join(", ")}`;
      case "min_of":
        return `the smaller of ${args.join(" and ")}`;
      case "max_of":
        return `the larger of ${args.join(" and ")}`;
      default:
        return `${name}(${args.join(", ")})`;
    }
  }

  value(node: ValueNode): string {
    switch (node.op) {
      case "literal":
        if (node.value === null) return "empty";
        return typeof node.value === "string" ? `"${node.value}"` : String(node.value);
      case "parameter":
        return `the value of ${this.names.parameter(node.parameter)}`;
      case "current_user":
        return node.attribute === "custom"
          ? `the current user's ${node.name ?? "attribute"}`
          : `the current user's ${node.attribute}`;
    }
  }

  predicate(p: Predicate, scope?: string): string {
    const f = (ref: string) => this.names.field(ref, scope);
    switch (p.op) {
      case "compare":
        return `${f(p.field)} ${CMP[p.cmp]} ${this.value(p.value)}`;
      case "in":
        return p.values.length === 1
          ? `${f(p.field)} = ${this.value(p.values[0] as ValueNode)}`
          : `${f(p.field)} is one of ${p.values.map((v) => this.value(v)).join(", ")}`;
      case "between":
        return `${f(p.field)} is between ${this.value(p.low)} and ${this.value(p.high)}`;
      case "is_null":
        return `${f(p.field)} is empty`;
      case "text": {
        const verb = { contains: "contains", starts_with: "starts with", ends_with: "ends with" }[
          p.match
        ];
        return `${f(p.field)} ${verb} "${p.value}"${p.case_sensitive ? " (case-sensitive)" : ""}`;
      }
      case "relative_period":
        return `${f(p.field)} is ${relativePeriod(p.period, p.start, p.end)}`;
      case "and":
      case "or":
        return p.args
          .map((a) =>
            a.op === "and" || a.op === "or"
              ? `(${this.predicate(a, scope)})`
              : this.predicate(a, scope),
          )
          .join(` ${p.op} `);
      case "not":
        return `not (${this.predicate(p.arg, scope)})`;
      case "compare_values":
        return `${this.operand(p.left, scope)} ${CMP[p.cmp]} ${this.operand(p.right, scope)}`;
      case "is_blank":
        return `${this.operand(p.arg, scope)} is empty`;
      case "opaque":
        return "an untranslated condition";
    }
  }

  operand(node: IrExpr, scope: string | undefined): string {
    return scope === undefined
      ? this.metric(node as MetricExpr, true)
      : this.row(node, scope, true);
  }

  modifier(m: ContextModifier): string {
    switch (m.op) {
      case "remove_filters": {
        const sel = m.keep_visual_selection ? " outside the user's selection" : "";
        switch (m.scope) {
          case "all":
            return `ignoring all filters${sel}`;
          case "dataset":
            return `ignoring filters on ${this.names.dataset(m.dataset)}${sel}`;
          case "fields":
            return `ignoring filters on ${m.fields.map((x) => this.names.field(x)).join(", ")}${sel}`;
          case "dataset_except":
            return `ignoring filters on ${this.names.dataset(m.dataset)} except ${m.except
              .map((x) => this.names.field(x))
              .join(", ")}${sel}`;
        }
        return "";
      }
      case "set_filter":
        return m.mode === "replace"
          ? `where ${this.predicate(m.predicate)}`
          : `also restricted to ${this.predicate(m.predicate)}`;
      case "use_relationship":
        return `using the relationship ${this.names.field(m.from)} → ${this.names.field(m.to)}`;
    }
  }

  time(t: TimeTransform): string {
    const period = PERIOD_WORD[t.period];
    switch (t.kind) {
      case "to_date":
        return t.year_end !== undefined && t.period === "year"
          ? `fiscal year to date (year ends ${t.year_end})`
          : `${period} to date`;
      case "shift": {
        const n = Math.abs(t.offset);
        const when = t.offset < 0 ? "earlier" : "later";
        return `for the same period ${count(n, period)} ${when}`;
      }
      case "parallel_period": {
        const n = Math.abs(t.offset);
        if (n === 1) return `for the whole ${t.offset < 0 ? "previous" : "next"} ${period}`;
        return `for the whole ${period} ${count(n, period)} ${t.offset < 0 ? "earlier" : "later"}`;
      }
      case "rolling":
        return `over the trailing ${count(t.count, period)}`;
    }
  }
}

function count(n: number, word: string): string {
  return `${NUMBER_WORDS[n] ?? String(n)} ${word}${n === 1 ? "" : "s"}`;
}

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * What follows "is" for a `relative_period`: `in the 30 days before today`, `today or in the 30
 * days before it`, `in the previous month`, …
 */
export function relativePeriod(period: TimePeriod, start?: number, end?: number): string {
  const anchor = period === "day" ? "today" : `the current ${period}`;
  const now = period === "day" ? "today" : `in the current ${period}`;
  const n = (k: number) => `${k} ${period}${k === 1 ? "" : "s"}`;
  // Open-ended: "in or after the period 30 days before today", "in or before the current month".
  const at = (k: number) =>
    k === 0 ? anchor : `the ${period} ${n(Math.abs(k))} ${k < 0 ? "before" : "after"} ${anchor}`;
  if (end === undefined) return `in or after ${at(start ?? 0)}`;
  if (start === undefined) return `in or before ${at(end)}`;
  if (start === end && Math.abs(start) <= 1) {
    if (start === 0) return now;
    if (period === "day") return start < 0 ? "yesterday" : "tomorrow";
    return `in the ${start < 0 ? "previous" : "next"} ${period}`;
  }
  if (start < 0 && end === -1) return `in the ${n(-start)} before ${anchor}`;
  if (start < 0 && end === 0) return `${now} or in the ${n(-start)} before it`;
  if (start === 1 && end > 0) return `in the ${n(end)} after ${anchor}`;
  if (start === 0 && end > 0) return `${now} or in the ${n(end)} after it`;
  return `in the ${period}s ${start} to ${end} counted from ${anchor}`;
}
