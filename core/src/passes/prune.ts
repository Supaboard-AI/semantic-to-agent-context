/**
 * Prune pass: trims metrics by certification, usage and visibility using a shared policy, so
 * every platform is pruned the same way. Anything a kept metric, visual, verified query,
 * parameter or calculation group depends on is always kept (the closure rule).
 */
import type { CoverageEntry } from "../driver.ts";
import { compareCodeUnits } from "../ids.ts";
import { collectIrRefs } from "../ir.ts";
import type { Metric, SemanticModel } from "../model.ts";

export interface PrunePolicy {
  /** Drop metrics certified as deprecated. */
  drop_deprecated: boolean;
  /** Drop hidden metrics that nothing references. */
  drop_hidden_unreferenced: boolean;
  /** Drop metrics whose known usage (views + queries) is below this. Unknown usage is kept. */
  min_usage?: number;
  /** Keep at most this many metrics, best-ranked first (the closure can add more). */
  max_metrics?: number;
}

export const DEFAULT_PRUNE_POLICY: PrunePolicy = {
  drop_deprecated: true,
  drop_hidden_unreferenced: false,
};

export interface PruneResult {
  model: SemanticModel;
  removed: CoverageEntry[];
}

const CERT_RANK = { certified: 0, promoted: 1, none: 2, deprecated: 3 } as const;

export function prune(
  model: SemanticModel,
  policy: PrunePolicy = DEFAULT_PRUNE_POLICY,
): PruneResult {
  const byId = new Map(model.metrics.map((m) => [m.id, m]));
  const deps = new Map(model.metrics.map((m) => [m.id, [...collectIrRefs(m.ir).metrics].sort()]));

  // How often each metric is referenced, and which metrics outside objects pin.
  const referencedBy = new Map<string, number>();
  for (const list of deps.values()) {
    for (const id of list) referencedBy.set(id, (referencedBy.get(id) ?? 0) + 1);
  }
  const pinned = new Set<string>();
  const pin = (id: string) => {
    pinned.add(id);
    referencedBy.set(id, (referencedBy.get(id) ?? 0) + 1);
  };
  for (const q of model.verified_queries) q.metrics.forEach(pin);
  for (const p of model.parameters) for (const c of p.choices) if ("metric" in c) pin(c.metric);
  for (const g of model.calculation_groups) collectIrRefs(g.items).metrics.forEach(pin);
  for (const r of model.presentation?.reports ?? []) {
    for (const page of r.pages) {
      for (const v of page.visuals) {
        // A visual's own IR (an implicit measure) can reference metrics too.
        for (const m of v.measures) {
          if ("metric" in m) pin(m.metric);
          else collectIrRefs(m.ir).metrics.forEach(pin);
        }
        for (const s of v.sort) if ("metric" in s.by) pin(s.by.metric);
        if (v.top_n?.by !== undefined) pin(v.top_n.by.metric);
      }
    }
  }

  // Apply the rules in order; the first rule that drops a metric names the reason.
  const reason = new Map<string, string>();
  const hasUsage = (m: Metric) => m.usage?.views !== undefined || m.usage?.queries !== undefined;
  const certified = (m: Metric) => m.certification?.status === "certified";
  for (const m of model.metrics) {
    if (policy.drop_deprecated && m.certification?.status === "deprecated") {
      reason.set(m.id, "prune.deprecated");
    } else if (policy.drop_hidden_unreferenced && m.hidden && !referencedBy.has(m.id)) {
      reason.set(m.id, "prune.hidden_unreferenced");
    } else if (
      policy.min_usage !== undefined &&
      !certified(m) &&
      hasUsage(m) &&
      usage(m) < policy.min_usage
    ) {
      reason.set(m.id, "prune.low_usage");
    }
  }
  if (policy.max_metrics !== undefined) {
    const ranked = model.metrics.filter((m) => !reason.has(m.id)).sort(metricRank(referencedBy));
    for (const m of ranked.slice(policy.max_metrics)) reason.set(m.id, "prune.max_metrics");
  }

  // Closure: keep everything that kept metrics and pinned objects depend on.
  const keep = new Set<string>();
  const visit = (id: string) => {
    if (keep.has(id) || !byId.has(id)) return;
    keep.add(id);
    for (const dep of deps.get(id) ?? []) visit(dep);
  };
  for (const m of model.metrics) if (!reason.has(m.id)) visit(m.id);
  for (const id of [...pinned].sort()) visit(id);

  const removed: CoverageEntry[] = model.metrics
    .filter((m) => !keep.has(m.id))
    .map((m) => ({
      kind: "pruned",
      level: "info",
      code: reason.get(m.id) ?? "prune.unknown",
      object: { type: "metric", id: m.id, name: m.name },
      message: MESSAGES[reason.get(m.id) ?? ""] ?? "removed by the prune policy",
    }));

  const metrics = model.metrics
    .filter((m) => keep.has(m.id))
    .map((m): Metric => {
      const { variant_of, ...rest } = m;
      const variants = m.variants.filter((v) => keep.has(v.metric));
      return variant_of !== undefined && keep.has(variant_of)
        ? { ...rest, variant_of, variants }
        : { ...rest, variants };
    });
  return { model: { ...model, metrics }, removed };
}

const usage = (m: Metric) => (m.usage?.views ?? 0) + (m.usage?.queries ?? 0);

/**
 * Best first: certification, then usage (views + queries), then how often other objects reference
 * the metric, then ID. Shared with outputs that list metrics by importance.
 */
export function metricRank(
  referencedBy: ReadonlyMap<string, number> = new Map(),
): (a: Metric, b: Metric) => number {
  return (a, b) =>
    CERT_RANK[a.certification?.status ?? "none"] - CERT_RANK[b.certification?.status ?? "none"] ||
    usage(b) - usage(a) ||
    (referencedBy.get(b.id) ?? 0) - (referencedBy.get(a.id) ?? 0) ||
    compareCodeUnits(a.id, b.id);
}

const MESSAGES: Record<string, string> = {
  "prune.deprecated": "deprecated in the source",
  "prune.hidden_unreferenced": "hidden and not referenced by anything",
  "prune.low_usage": "usage is below the policy's min_usage",
  "prune.max_metrics": "ranked below the policy's max_metrics",
};
