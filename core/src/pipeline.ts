/**
 * The shared build pipeline after the drivers (see architecture.md "Data flow"):
 * validate → prune → dedupe → definitions → validate again → merge → conflicts.
 */
import { type CoverageReport, coverageReport, type NormalizeResult } from "./driver.ts";
import { compareCodeUnits } from "./ids.ts";
import { conflicts } from "./passes/conflicts.ts";
import { dedupe } from "./passes/dedupe.ts";
import { definitions } from "./passes/definitions.ts";
import { type Context, merge } from "./passes/merge.ts";
import { DEFAULT_PRUNE_POLICY, type PrunePolicy, prune } from "./passes/prune.ts";
import { assertValidModel, type ValidationIssue } from "./validate.ts";

export interface PipelineOptions {
  prune?: Partial<PrunePolicy>;
}

export interface PipelineResult {
  context: Context;
  /** One per source, sorted by source ID; counts reflect the final model. */
  coverage: CoverageReport[];
  /** Validation warnings, per source. */
  warnings: Array<ValidationIssue & { source: string }>;
}

/** Throws `ModelValidationError` if a driver produced an invalid model. */
export function buildContext(
  results: readonly NormalizeResult[],
  options: PipelineOptions = {},
): PipelineResult {
  const policy: PrunePolicy = { ...DEFAULT_PRUNE_POLICY, ...options.prune };
  const warnings: PipelineResult["warnings"] = [];
  const coverage: CoverageReport[] = [];
  const models = results.map(({ model, report }) => {
    for (const w of assertValidModel(model)) warnings.push({ ...w, source: model.id });
    const pruned = prune(model, policy);
    const final = definitions(dedupe(pruned.model));
    // The passes must keep the model valid; an error here is a bug in core, not in the driver.
    assertValidModel(final);
    coverage.push(coverageReport(final, [...report.entries, ...pruned.removed]));
    return final;
  });
  coverage.sort((a, b) => compareCodeUnits(a.source, b.source));
  return { context: conflicts(merge(models)), coverage, warnings };
}
