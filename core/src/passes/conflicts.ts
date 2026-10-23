/**
 * Conflicts pass: finds business terms defined in more than one model ("Revenue" in Power BI and
 * in Metabase) and says whether the definitions agree. Definitions are compared by IR, after
 * replacing field and dataset references with their physical binding and inlining referenced
 * metrics, so two models over the same warehouse columns compare equal.
 */
import { compareCodeUnits, type FieldRef, parseFieldRef } from "../ids.ts";
import { collectIrRefs, irStatus, type MetricExpr, mapIrRefs } from "../ir.ts";
import type { SemanticModel } from "../model.ts";
import { stableStringify } from "../stable-json.ts";
import { type Conflict, type Context, type ModelRef, physicalTable } from "./merge.ts";

/** Lowercase, no diacritics, punctuation collapsed to single spaces. */
export function normalizeTerm(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9%#]+/g, " ")
    .trim();
}

export function conflicts(context: Context): Context {
  const members = new Map<string, Array<ModelRef & { name: string }>>();
  for (const model of context.models) {
    for (const metric of model.metrics) {
      const terms = new Set(
        [metric.name, ...(metric.ai_context?.synonyms ?? [])].map(normalizeTerm),
      );
      for (const term of terms) {
        if (term === "") continue;
        const list = members.get(term) ?? [];
        list.push({ model: model.id, id: metric.id, name: metric.name });
        members.set(term, list);
      }
    }
  }

  const fingerprints = new Map<string, { status: ReturnType<typeof irStatus>; print: string }>();
  const fingerprint = (ref: ModelRef) => {
    const key = `${ref.model}/${ref.id}`;
    let fp = fingerprints.get(key);
    if (fp === undefined) {
      const model = context.models.find((m) => m.id === ref.model) as SemanticModel;
      const state = { comparable: true };
      const ir = physicalIr(model, ref.id, new Set(), state);
      fp = { status: state.comparable ? irStatus(ir) : "opaque", print: stableStringify(ir) };
      fingerprints.set(key, fp);
    }
    return fp;
  };

  // One conflict per distinct set of metrics; a synonym match and a name match on the same set
  // collapse to the first term.
  const seen = new Set<string>();
  const found: Conflict[] = [];
  for (const term of [...members.keys()].sort(compareCodeUnits)) {
    const refs = (members.get(term) ?? []).sort(
      (a, b) => compareCodeUnits(a.model, b.model) || compareCodeUnits(a.id, b.id),
    );
    if (new Set(refs.map((r) => r.model)).size < 2) continue;
    const setKey = refs.map((r) => `${r.model}/${r.id}`).join(",");
    if (seen.has(setKey)) continue;
    seen.add(setKey);
    const prints = refs.map(fingerprint);
    const status = prints.some((p) => p.status !== "complete")
      ? "unknown"
      : new Set(prints.map((p) => p.print)).size === 1
        ? "agree"
        : "differ";
    found.push({ term, status, metrics: refs });
  }
  return { ...context, conflicts: found };
}

/**
 * A metric's IR with metric references inlined and references to fields and datasets replaced
 * by physical locations. A reference without a physical location makes the metric not
 * comparable across models (`state.comparable = false`).
 */
function physicalIr(
  model: SemanticModel,
  metricId: string,
  stack: Set<string>,
  state: { comparable: boolean },
): MetricExpr {
  const metric = model.metrics.find((m) => m.id === metricId);
  if (metric === undefined || stack.has(metricId)) {
    return { op: "opaque", reason: `unresolved metric ${metricId}` };
  }
  const datasets = new Map(model.datasets.map((d) => [d.id, d]));
  const tableOf = (id: string) => {
    const d = datasets.get(id);
    const table = d && physicalTable(model, d);
    if (table !== undefined) return table;
    state.comparable = false;
    return `${model.id}:${id}`;
  };
  const columnOf = (ref: FieldRef) => {
    const parsed = parseFieldRef(ref);
    const dataset = parsed && datasets.get(parsed.dataset);
    const field = dataset?.fields.find((f) => f.id === parsed?.field);
    const table = dataset && physicalTable(model, dataset);
    const b = field?.binding;
    if (
      table !== undefined &&
      b !== undefined &&
      (b.status === "bound" || b.status === "inferred")
    ) {
      const column = b.column ?? (b.path ?? []).join(".");
      if (column !== "") return `${table}.${column}`.toLowerCase();
    }
    state.comparable = false;
    return `${model.id}:${ref}`;
  };
  const mapped = mapIrRefs(metric.ir, { field: columnOf, dataset: tableOf });
  // Parameter IDs are model-local and their values differ per model.
  if (collectIrRefs(mapped).parameters.size > 0) state.comparable = false;
  stack.add(metricId);
  const inlined = inline(mapped, (id) => physicalIr(model, id, stack, state));
  stack.delete(metricId);
  return inlined;
}

function inline(node: MetricExpr, resolve: (id: string) => MetricExpr): MetricExpr {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    const record = value as Record<string, unknown>;
    if (record["op"] === "metric" && typeof record["metric"] === "string") {
      return resolve(record["metric"]);
    }
    return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, walk(v)]));
  };
  return walk(node) as MetricExpr;
}
