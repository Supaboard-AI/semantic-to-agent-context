export { conflicts, normalizeTerm } from "./conflicts.ts";
export { dedupe, timeVariantLabel } from "./dedupe.ts";
export {
  definitions,
  describeMetricExpr,
  describePredicate,
  Names,
  templateDefinition,
} from "./definitions.ts";
export {
  type Conflict,
  type Context,
  MergeError,
  type ModelRef,
  merge,
  physicalTable,
  type SharedEntity,
} from "./merge.ts";
export {
  DEFAULT_PRUNE_POLICY,
  metricRank,
  type PrunePolicy,
  type PruneResult,
  prune,
} from "./prune.ts";
