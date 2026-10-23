/**
 * Worked examples (docs/plans/context-builder.md §7, ADR-8 mitigation 1): a few verified queries
 * per domain, chosen so the tricky metrics get one first. We never write examples ourselves.
 */
import {
  type MetricExpr,
  type SemanticModel,
  sortBy,
  type VerifiedQuery,
  visitIr,
} from "@s2ac/core";

export const EXAMPLES_PER_DOMAIN = 3;

/** Queries using a tricky metric first, then the rest; each group by ID. */
export function pickExamples(model: SemanticModel): VerifiedQuery[] {
  const metrics = new Map(model.metrics.map((m) => [m.id, m]));
  const usesTricky = (q: VerifiedQuery) =>
    q.metrics.some((id) => {
      const m = metrics.get(id);
      return m !== undefined && isTricky(m.ir);
    });
  const sorted = sortBy(model.verified_queries, (q) => q.id);
  return [...sorted.filter(usesTricky), ...sorted.filter((q) => !usesTricky(q))].slice(
    0,
    EXAMPLES_PER_DOMAIN,
  );
}

/** Filters, filter-context changes, time intelligence and grain changes are where agents slip. */
export function isTricky(ir: MetricExpr): boolean {
  let tricky = false;
  visitIr(ir, (node) => {
    if (
      node.op === "in_context" ||
      node.op === "time" ||
      node.op === "at_grain" ||
      (node.op === "aggregate" && node.filter !== undefined)
    ) {
      tricky = true;
    }
  });
  return tricky;
}
