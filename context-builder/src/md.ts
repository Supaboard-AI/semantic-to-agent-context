/** Small markdown helpers shared by the templates. Everything here is deterministic. */
import { compareCodeUnits, type PlatformId } from "@s2ac/core";

/** An explicit anchor, so links never depend on how a renderer slugifies headings. */
export function anchor(id: string): string {
  return `<a id="${id}"></a>`;
}

/** Text safe inside a table cell: pipes escaped, line breaks collapsed. */
export function cell(text: string | undefined): string {
  return (text ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ");
}

export function table(header: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

/** A fenced block whose fence is longer than any backtick run in `text`. */
export function fence(lang: string, text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const marks = "`".repeat(longest + 1);
  return `${marks}${lang}\n${text.trimEnd()}\n${marks}`;
}

/**
 * One-line JSON for IR trees: `op` first (it says what the node is), then the other keys sorted
 * by code unit, so equal trees always print the same.
 */
export function compactJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(compactJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const keys = Object.keys(value).sort((a, b) =>
    a === "op" ? -1 : b === "op" ? 1 : compareCodeUnits(a, b),
  );
  const record = value as Record<string, unknown>;
  return `{${keys.map((k) => `${JSON.stringify(k)}:${compactJson(record[k])}`).join(",")}}`;
}

export const PLATFORM_NAMES: Record<PlatformId, string> = {
  "power-bi": "Power BI",
  metabase: "Metabase",
  tableau: "Tableau",
  looker: "Looker",
};

/** Fence language per expression dialect or query language. */
export const FENCE_LANG: Record<string, string> = {
  dax: "dax",
  m: "m",
  tableau: "tableau",
  mbql: "json",
  lookml: "lookml",
  sql: "sql",
  mongodb: "json",
  other: "",
};

export const CARDINALITY_TEXT = {
  many_to_one: "many-to-one",
  one_to_one: "one-to-one",
  many_to_many: "many-to-many",
  unknown: "cardinality unknown",
} as const;

/** `"a, b, c and 3 more"`. */
export function capList(items: readonly string[], max: number): string {
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, max).join(", ")} and ${items.length - max} more`;
}
