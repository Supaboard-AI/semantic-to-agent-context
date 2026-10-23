/** `glossary.md`: synonyms → canonical names, a grep target (docs/plans/context-builder.md §5). */
import { compareCodeUnits, normalizeTerm } from "@s2ac/core";
import { GLOSSARY_PATH } from "../layout.ts";
import { cell, table } from "../md.ts";
import type { ModelView } from "./common.ts";

/** Undefined when no object has synonyms, so the file is left out. */
export function renderGlossary(views: readonly ModelView[], title: string): string | undefined {
  const path = GLOSSARY_PATH;
  const rows: Array<{ term: string; means: string }> = [];
  const add = (synonyms: readonly string[] | undefined, means: string) => {
    for (const s of synonyms ?? []) {
      const term = normalizeTerm(s);
      if (term !== "") rows.push({ term, means });
    }
  };
  for (const view of views) {
    for (const m of view.metrics) add(m.ai_context?.synonyms, `metric ${view.metricLink(path, m)}`);
    for (const d of view.datasets) {
      add(d.ai_context?.synonyms, `entity ${view.entityLink(path, d)}`);
      for (const f of view.visibleFields(d)) {
        add(f.ai_context?.synonyms, `field ${view.entityLink(path, d, `${d.id}.${f.id}`)}`);
      }
    }
  }
  if (rows.length === 0) return undefined;
  const unique = [...new Map(rows.map((r) => [`${r.term}\u0000${r.means}`, r])).values()].sort(
    (a, b) => compareCodeUnits(a.term, b.term) || compareCodeUnits(a.means, b.means),
  );
  return `# ${title}\n\n${table(
    ["Term", "Means"],
    unique.map((r) => [cell(r.term), r.means]),
  )}\n`;
}
