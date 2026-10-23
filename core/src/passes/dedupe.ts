/**
 * Dedupe pass: recognises time-intelligence variants of a base metric ("Sales Amount (LY)",
 * "(YTD)", "(Δ LY)", "(% Δ LY)") and links them with `variant_of` / `variants`, so outputs can
 * render one base metric with its variants. It removes nothing: visuals still point at variants.
 */
import { compareCodeUnits } from "../ids.ts";
import type { MetricExpr, TimePeriod, TimeTransform } from "../ir.ts";
import type { Metric, MetricVariant, SemanticModel } from "../model.ts";

interface Lineage {
  base: string;
  /** Empty for the base itself. */
  kind: string;
}

const LETTER: Record<TimePeriod, string> = {
  day: "d",
  week: "w",
  month: "m",
  quarter: "q",
  year: "y",
};

/** `ly`, `ytd`, `rolling_12m`, `py`, `2y_ago`, … */
export function timeVariantLabel(t: TimeTransform): string {
  const p = LETTER[t.period];
  switch (t.kind) {
    case "to_date":
      return t.year_end !== undefined && t.period === "year" ? "fytd" : `${p}td`;
    case "shift":
      if (t.offset === -1) return `l${p}`;
      if (t.offset === 1) return `n${p}`;
      return t.offset < 0 ? `${-t.offset}${p}_ago` : `${t.offset}${p}_ahead`;
    case "parallel_period":
      if (t.offset === -1) return `p${p}`;
      return t.offset < 0 ? `${-t.offset}${p}_ago_full` : `${t.offset}${p}_ahead_full`;
    case "rolling":
      return `rolling_${t.count}${p}`;
  }
}

export function dedupe(model: SemanticModel): SemanticModel {
  const byId = new Map(model.metrics.map((m) => [m.id, m]));
  const memo = new Map<string, Lineage>();
  const resolving = new Set<string>();

  /** The lineage of a metric: its base and the variant kind relative to it. */
  const lineageOf = (id: string): Lineage => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const metric = byId.get(id);
    if (metric === undefined || resolving.has(id)) return { base: id, kind: "" };
    resolving.add(id);
    const found = classify(metric.ir);
    resolving.delete(id);
    const lineage = found !== undefined && found.base !== id ? found : { base: id, kind: "" };
    memo.set(id, lineage);
    return lineage;
  };

  /** Recognises the variant shapes; undefined when the IR isn't one. */
  const classify = (ir: MetricExpr): Lineage | undefined => {
    const inner = (node: MetricExpr): Lineage | undefined => {
      if (node.op === "metric") return lineageOf(node.metric);
      if (node.op === "time") {
        const of = inner(node.of);
        if (of === undefined) return undefined;
        return { base: of.base, kind: join(of.kind, timeVariantLabel(node.transform)) };
      }
      return undefined;
    };
    if (ir.op === "time") return inner(ir);
    const delta = deltaOf(ir);
    if (delta !== undefined) return delta;
    if (ir.op === "divide" && ir.denominator.op === "metric") {
      const d = deltaOf(ir.numerator);
      if (d !== undefined && sameVariant(ir.numerator, ir.denominator.metric)) {
        return { base: d.base, kind: `pct_${d.kind}` };
      }
    }
    return undefined;
  };

  /** `B - V` where V is a variant of B: kind `delta_<V's kind>`. */
  const deltaOf = (node: MetricExpr): Lineage | undefined => {
    if (node.op !== "subtract" || node.args.length !== 2) return undefined;
    const [a, b] = node.args as [MetricExpr, MetricExpr];
    if (a.op !== "metric" || b.op !== "metric") return undefined;
    const left = lineageOf(a.metric);
    const right = lineageOf(b.metric);
    if (left.kind !== "" || right.kind === "" || right.base !== left.base) return undefined;
    return { base: left.base, kind: `delta_${right.kind}` };
  };

  /** True when `numerator` is `B - V` and `denominatorId` is that same V. */
  const sameVariant = (numerator: MetricExpr, denominatorId: string) =>
    numerator.op === "subtract" &&
    numerator.args[1]?.op === "metric" &&
    numerator.args[1].metric === denominatorId;

  const variants = new Map<string, MetricVariant[]>();
  for (const m of model.metrics) {
    const { base, kind } = lineageOf(m.id);
    if (kind === "") continue;
    const list = variants.get(base) ?? [];
    list.push({ metric: m.id, kind });
    variants.set(base, list);
  }

  const metrics = model.metrics.map((m): Metric => {
    const { variant_of: _drop, ...rest } = m;
    const { base, kind } = lineageOf(m.id);
    const own = (variants.get(m.id) ?? []).sort(
      (a, b) => compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.metric, b.metric),
    );
    return kind === "" ? { ...rest, variants: own } : { ...rest, variant_of: base, variants: own };
  });
  return { ...model, metrics };
}

function join(a: string, b: string): string {
  return a === "" ? b : `${a}_${b}`;
}
