/**
 * Synonyms from Q&A linguistic metadata (`cultures/*.tmdl`, docs/plans/platforms.md §10). Only
 * terms a person wrote (`Authored`, or no state) or Power BI derived from the names
 * (`Generated`) are kept; thesaurus `Suggested` terms are guesses and are dropped.
 */

/** Synonyms keyed by `table` or `table\u0000property` (names lowercased). */
export type Synonyms = Map<string, string[]>;

export function synonymKey(table: string, property?: string): string {
  return property === undefined
    ? table.toLowerCase()
    : `${table.toLowerCase()}\u0000${property.toLowerCase()}`;
}

interface LsdlEntity {
  Definition?: { Binding?: { ConceptualEntity?: string; ConceptualProperty?: string } };
  Terms?: Array<Record<string, { State?: string }>>;
}

/** Reads one `linguisticMetadata` JSON document; returns undefined when it isn't JSON. */
export function readLinguisticMetadata(
  json: string,
): { synonyms: Synonyms; dropped: number } | undefined {
  let doc: { Entities?: Record<string, LsdlEntity> };
  try {
    doc = JSON.parse(json);
  } catch {
    return undefined;
  }
  const synonyms: Synonyms = new Map();
  let dropped = 0;
  for (const entity of Object.values(doc.Entities ?? {})) {
    const binding = entity.Definition?.Binding;
    if (binding?.ConceptualEntity === undefined) continue;
    const own = (binding.ConceptualProperty ?? binding.ConceptualEntity).toLowerCase();
    const key = synonymKey(binding.ConceptualEntity, binding.ConceptualProperty);
    const terms = synonyms.get(key) ?? [];
    for (const term of entity.Terms ?? []) {
      for (const [word, info] of Object.entries(term)) {
        if (info.State === "Suggested") {
          dropped++;
          continue;
        }
        if (word.toLowerCase() !== own && !terms.includes(word)) terms.push(word);
      }
    }
    if (terms.length > 0) synonyms.set(key, terms.sort());
  }
  return { synonyms, dropped };
}
