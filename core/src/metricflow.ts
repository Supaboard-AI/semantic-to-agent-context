/**
 * Maps the IR onto dbt MetricFlow's metric types (plans/core.md §8), for the mapping notes,
 * the Ossie/MetricFlow exporters and coverage stats. `null` means MetricFlow can't express it;
 * exporters then keep the IR in an extension.
 */
import type { MetricExpr } from "./ir.ts";

export type MetricFlowType = "simple" | "ratio" | "cumulative" | "derived";

export function metricFlowType(ir: MetricExpr): MetricFlowType | null {
  if (isSimple(ir)) return "simple";
  switch (ir.op) {
    case "divide":
      if (isOperand(ir.numerator) && isOperand(ir.denominator)) return "ratio";
      return derivable(ir) ? "derived" : null;
    case "time":
      if (
        (ir.transform.kind === "to_date" || ir.transform.kind === "rolling") &&
        isOperand(ir.of)
      ) {
        return "cumulative";
      }
      return derivable(ir) ? "derived" : null;
    default:
      return derivable(ir) ? "derived" : null;
  }
}

/**
 * An aggregate, optionally under filters only (a MetricFlow simple metric with `filter`).
 * MetricFlow filters intersect; a `replace` filter differs only when the question also filters
 * the same field, so it is mapped too and the IR stays the authority.
 */
function isSimple(ir: MetricExpr): boolean {
  if (ir.op === "aggregate") return true;
  return (
    ir.op === "in_context" &&
    ir.modifiers.length > 0 &&
    ir.modifiers.every((m) => m.op === "set_filter") &&
    isSimple(ir.of)
  );
}

/** Something a ratio or cumulative metric can point at. */
function isOperand(ir: MetricExpr): boolean {
  return ir.op === "metric" || isSimple(ir);
}

/** True when every node can be written as a MetricFlow derived metric over input metrics. */
function derivable(ir: MetricExpr): boolean {
  if (isOperand(ir)) return true;
  switch (ir.op) {
    case "literal":
      return true;
    case "add":
    case "subtract":
    case "multiply":
    case "function":
      return ir.args.every(derivable);
    case "divide":
      return derivable(ir.numerator) && derivable(ir.denominator);
    case "negate":
      return derivable(ir.arg);
    case "time":
      // offset_window covers shifts; to_date/rolling need a cumulative input metric.
      return ir.transform.kind !== "parallel_period" && derivable(ir.of);
    case "in_context":
      // A derived metric may filter its input metrics.
      return ir.modifiers.every((m) => m.op === "set_filter") && derivable(ir.of);
    case "if":
      return derivable(ir.when_true) && (ir.when_false === undefined || derivable(ir.when_false));
    default:
      // in_context with remove_filters/use_relationship, iterate, at_grain, parameters,
      // selected_metric and opaque have no MetricFlow equivalent.
      return false;
  }
}
