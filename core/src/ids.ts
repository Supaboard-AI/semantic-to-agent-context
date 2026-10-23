/** Slug IDs: lowercase ASCII words joined by `_`. They never contain dots (see `FieldRef`). */
export const SLUG_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

/** A field reference: `"<dataset_id>.<field_id>"`. */
export type FieldRef = `${string}.${string}`;

const SYMBOL_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/#/g, " count "],
  [/%/g, " pct "],
  [/[Δ∆]/g, " delta "],
  [/&/g, " and "],
  [/\+/g, " plus "],
];

export function isSlug(value: unknown): value is string {
  return typeof value === "string" && SLUG_PATTERN.test(value);
}

/**
 * Turns a display name into a slug: `"Sales Amount (% Δ LY)"` → `"sales_amount_pct_delta_ly"`.
 * Never returns an empty string; a name with no usable characters becomes `"x"`.
 */
export function slugify(name: string): string {
  let text = name;
  for (const [pattern, word] of SYMBOL_WORDS) text = text.replace(pattern, word);
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug === "" ? "x" : slug;
}

/**
 * Hands out unique slugs within one namespace by suffixing `_2`, `_3`, …. The result depends on
 * call order, so callers must allocate in a deterministic (sorted) order.
 */
export class SlugAllocator {
  readonly #taken = new Set<string>();

  allocate(name: string): string {
    const base = slugify(name);
    let slug = base;
    for (let n = 2; this.#taken.has(slug); n++) slug = `${base}_${n}`;
    this.#taken.add(slug);
    return slug;
  }

  /** Reserves an exact slug, failing if it is taken. */
  reserve(slug: string): string {
    if (!isSlug(slug)) throw new Error(`not a slug: "${slug}"`);
    if (this.#taken.has(slug)) throw new Error(`slug already taken: "${slug}"`);
    this.#taken.add(slug);
    return slug;
  }
}

export function fieldRef(dataset: string, field: string): FieldRef {
  return `${dataset}.${field}`;
}

/** Splits a field reference, or returns undefined if it is not `<slug>.<slug>`. */
export function parseFieldRef(ref: string): { dataset: string; field: string } | undefined {
  const parts = ref.split(".");
  if (parts.length !== 2) return undefined;
  const [dataset, field] = parts as [string, string];
  return isSlug(dataset) && isSlug(field) ? { dataset, field } : undefined;
}

/** Orders strings by UTF-16 code unit, never by locale (ADR-6). */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => compareCodeUnits(key(a), key(b)));
}
