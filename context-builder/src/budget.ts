/**
 * Byte budgets (docs/plans/context-builder.md §8). Budgets are in UTF-8 bytes, so no tokenizer is
 * needed (ADR-7); the manifest also records a rough token estimate.
 */
import type { FileKind, Profile } from "./profiles.ts";

const encoder = new TextEncoder();

export function byteLength(text: string): number {
  return encoder.encode(text).length;
}

// ponytail: ~4 bytes per token is rough for non-English text and code; use a real tokenizer only
// if the benchmark shows budgets in the wrong place.
export function estimateTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

export interface SizedFile {
  path: string;
  kind: FileKind;
  bytes: number;
}

export class BudgetError extends Error {
  override name = "BudgetError";

  constructor(readonly over: ReadonlyArray<SizedFile & { budget: number }>) {
    super(
      `${over.length} file(s) over budget:\n${over
        .map((f) => `  ${f.path}: ${f.bytes} bytes, budget ${f.budget} (${f.kind})`)
        .join("\n")}`,
    );
  }
}

/** Throws one `BudgetError` listing every file over its profile budget, never only the first. */
export function checkBudgets(files: readonly SizedFile[], profile: Profile): void {
  const over = files.flatMap((f) => {
    const budget = profile.budgets[f.kind];
    return budget !== undefined && f.bytes > budget ? [{ ...f, budget }] : [];
  });
  if (over.length > 0) throw new BudgetError(over);
}
