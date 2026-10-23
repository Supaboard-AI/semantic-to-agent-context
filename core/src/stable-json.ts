/**
 * Serialises a value to JSON with object keys sorted by UTF-16 code unit (never by locale),
 * two-space indentation and a trailing newline, so equal values always produce identical bytes
 * (ADR-6). Throws on values JSON would silently drop or change: undefined, functions, symbols,
 * bigints, non-finite numbers and non-plain objects.
 */
export function stableStringify(value: unknown): string {
  return `${JSON.stringify(normalise(value, "$"), null, 2)}\n`;
}

function normalise(value: unknown, path: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path}: non-finite number ${value}`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, i) => normalise(item, `${path}[${i}]`));
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(`${path}: only plain objects can be serialised`);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareCodeUnits)) {
      const child = (value as Record<string, unknown>)[key];
      if (child === undefined) throw new TypeError(`${path}.${key}: undefined value`);
      out[key] = normalise(child, `${path}.${key}`);
    }
    return out;
  }
  throw new TypeError(`${path}: cannot serialise ${typeof value}`);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
