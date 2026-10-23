/** Building coverage entries the same way in every driver (docs/plans/platforms.md §6). */
import {
  type CoverageEntry,
  type CoverageKind,
  type CoverageReport,
  coverageReport,
  isSlug,
  type SemanticModel,
  sortCoverage,
  stableStringify,
} from "@s2ac/core";
import { HttpError } from "./http.ts";
import type { Paged } from "./paginate.ts";

/** Code prefixes, one per platform. */
export const COVERAGE_PREFIXES = {
  "power-bi": "pbi",
  metabase: "mb",
  tableau: "tab",
  looker: "looker",
} as const;

export const DEFAULT_LEVELS: Record<CoverageKind, CoverageEntry["level"]> = {
  skipped: "info",
  note: "info",
  pruned: "info",
  unmapped: "warning",
  partial: "warning",
  permission: "warning",
  unsupported: "warning",
  blocker: "error",
};

/** More `skipped` entries than this with the same code and object type collapse into one. */
export const COLLAPSE_THRESHOLD = 10;
const COLLAPSED_NAMES = 5;

export type CoverageObject = CoverageEntry["object"];

export class CoverageCollector {
  private readonly items: CoverageEntry[] = [];
  private readonly keys = new Set<string>();

  constructor(readonly prefix: string) {
    if (!isSlug(prefix)) throw new Error(`coverage prefix "${prefix}" is not a slug`);
  }

  /** Adds an entry; `code` is the slug after the prefix. Identical entries are kept once. */
  add(
    kind: Exclude<CoverageKind, "pruned">,
    code: string,
    object: CoverageObject,
    message: string,
    level: CoverageEntry["level"] = DEFAULT_LEVELS[kind],
  ): this {
    if ((kind as CoverageKind) === "pruned") {
      throw new Error("`pruned` entries come from core's prune pass, not from drivers");
    }
    if (!isSlug(code)) throw new Error(`coverage code "${code}" is not a slug`);
    const entry: CoverageEntry = { kind, level, code: `${this.prefix}.${code}`, object, message };
    const key = stableStringify(entry);
    if (!this.keys.has(key)) {
      this.keys.add(key);
      this.items.push(entry);
    }
    return this;
  }

  skipped(code: string, object: CoverageObject, message: string): this {
    return this.add("skipped", code, object, message);
  }
  note(code: string, object: CoverageObject, message: string): this {
    return this.add("note", code, object, message);
  }
  unmapped(code: string, object: CoverageObject, message: string): this {
    return this.add("unmapped", code, object, message);
  }
  partial(code: string, object: CoverageObject, message: string): this {
    return this.add("partial", code, object, message);
  }
  permission(code: string, object: CoverageObject, message: string): this {
    return this.add("permission", code, object, message);
  }
  unsupported(code: string, object: CoverageObject, message: string): this {
    return this.add("unsupported", code, object, message);
  }
  blocker(code: string, object: CoverageObject, message: string): this {
    return this.add("blocker", code, object, message);
  }

  /**
   * Records a failed request: 401/403 → `permission` (`http_forbidden`), 404 → `partial`
   * (`http_not_found`), any other status or a network error → `partial` (`http_error`).
   */
  httpError(error: unknown, object: CoverageObject): this {
    if (error instanceof HttpError) {
      const at = `${error.method} ${pathOf(error.url)}`;
      if (error.status === 401 || error.status === 403) {
        return this.permission(
          "http_forbidden",
          object,
          `${at} returned ${error.status}; the credential can't read this object`,
        );
      }
      if (error.status === 404) {
        return this.partial(
          "http_not_found",
          object,
          `${at} returned 404; the object was not found`,
        );
      }
      return this.partial("http_error", object, `${at} returned ${error.status}; read skipped`);
    }
    const name = error instanceof Error ? error.name : "Error";
    return this.partial("http_error", object, `request failed (${name}); read skipped`);
  }

  /** Records a list that a page limit cut short. */
  pagination(paged: Paged<unknown>, object: CoverageObject): this {
    if (paged.complete) return this;
    return this.partial(
      "truncated",
      object,
      `only the first ${paged.items.length} item(s) in ${paged.pages} page(s) were read`,
    );
  }

  /** Sorted, with noisy `skipped` entries collapsed. */
  entries(): CoverageEntry[] {
    return sortCoverage(collapse(this.items));
  }

  /** `core`'s `coverageReport`, so counts always come from the model. */
  report(model: SemanticModel): CoverageReport {
    return coverageReport(model, this.entries());
  }
}

/** The path of a URL, or the text unchanged if it isn't one. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function collapse(entries: readonly CoverageEntry[]): CoverageEntry[] {
  const groups = new Map<string, CoverageEntry[]>();
  for (const e of entries) {
    if (e.kind !== "skipped") continue;
    const key = `${e.level}\u0000${e.code}\u0000${e.object.type}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const collapsed = new Set<CoverageEntry>();
  const out: CoverageEntry[] = [];
  for (const group of groups.values()) {
    if (group.length <= COLLAPSE_THRESHOLD) continue;
    for (const e of group) collapsed.add(e);
    const sorted = sortCoverage(group);
    const first = sorted[0] as CoverageEntry;
    const names = sorted.map((e) => e.object.name);
    const shown = names.slice(0, COLLAPSED_NAMES).join(", ");
    const more = names.length - COLLAPSED_NAMES;
    out.push({
      kind: first.kind,
      level: first.level,
      code: first.code,
      object: { type: first.object.type, name: `${group.length} objects` },
      message: `${first.message} (${shown}, … +${more} more)`,
    });
  }
  return [...entries.filter((e) => !collapsed.has(e)), ...out];
}
