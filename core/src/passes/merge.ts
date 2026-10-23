/**
 * Merge pass: combines the models from every configured source into one `Context`. Models stay
 * separate (each keeps its own IDs); merge adds the cross-model facts outputs need: which
 * datasets are the same physical table, and (via the conflicts pass) which terms disagree.
 */
import { compareCodeUnits, sortBy } from "../ids.ts";
import type { Dataset, SemanticModel } from "../model.ts";

/** A reference to an object in a specific model. */
export interface ModelRef {
  model: string;
  id: string;
}

/** Datasets in different models bound to the same physical table. */
export interface SharedEntity {
  /** `<kind>:<database>.<schema>.<table>`, lowercased; missing parts are empty. */
  physical: string;
  datasets: ModelRef[];
}

export interface Conflict {
  /** The normalized term the metrics share (name or synonym). */
  term: string;
  /**
   * `agree`: same definition after mapping fields to physical columns. `differ`: different
   * definitions. `unknown`: they can't be compared, because an IR is not complete, a field or
   * dataset has no physical binding, or a parameter is involved.
   */
  status: "agree" | "differ" | "unknown";
  metrics: Array<ModelRef & { name: string }>;
}

export interface Context {
  models: SemanticModel[];
  shared_entities: SharedEntity[];
  conflicts: Conflict[];
}

export class MergeError extends Error {
  override name = "MergeError";
}

export function merge(models: readonly SemanticModel[]): Context {
  const sorted = sortBy(models, (m) => m.id);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]?.id === sorted[i - 1]?.id) {
      throw new MergeError(`two sources produced a model with ID "${sorted[i]?.id}"`);
    }
  }

  const groups = new Map<string, ModelRef[]>();
  for (const model of sorted) {
    for (const dataset of model.datasets) {
      const key = physicalTable(model, dataset);
      if (key === undefined) continue;
      const list = groups.get(key) ?? [];
      list.push({ model: model.id, id: dataset.id });
      groups.set(key, list);
    }
  }
  const shared_entities = [...groups.entries()]
    .filter(([, refs]) => new Set(refs.map((r) => r.model)).size > 1)
    .map(([physical, datasets]) => ({ physical, datasets }))
    .sort((a, b) => compareCodeUnits(a.physical, b.physical));

  return { models: sorted, shared_entities, conflicts: [] };
}

/** The physical table key of a bound or inferred dataset, else undefined. */
export function physicalTable(model: SemanticModel, dataset: Dataset): string | undefined {
  const b = dataset.binding;
  if ((b.status !== "bound" && b.status !== "inferred") || b.table === undefined) return undefined;
  const source = model.datasources.find((d) => d.id === b.datasource);
  const parts = [b.database ?? source?.database ?? "", b.schema ?? source?.schema ?? "", b.table];
  return `${source?.kind ?? "unknown"}:${parts.join(".")}`.toLowerCase();
}
