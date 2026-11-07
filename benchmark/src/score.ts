/**
 * Scoring (docs/plans/benchmark.md §4): a result is correct when it contains the gold result. Every
 * gold column must match a distinct result column (extra columns are fine), and the rows must
 * match as a multiset under that mapping. Row order is ignored.
 */
import type { Result, Value } from "./db.ts";

/** Numbers within max(0.01, 1e-6 × |gold|); numeric text counts as a number. */
export function same(gold: Value, got: Value): boolean {
  if (gold === null || got === null) return gold === got;
  if (typeof gold === "number") {
    const n = typeof got === "number" ? got : typeof got === "string" ? Number(got) : Number.NaN;
    return Number.isFinite(n) && Math.abs(n - gold) <= Math.max(0.01, 1e-6 * Math.abs(gold));
  }
  if (typeof got === "number" && typeof gold === "string") return same(Number(gold), got);
  return normalizeText(gold) === normalizeText(got);
}

function normalizeText(v: Value): string {
  // Dates and timestamps compare by their ISO form, with an empty time dropped.
  return String(v)
    .trim()
    .replace(/^(\d{4}-\d{2}-\d{2})[T ]00:00:00(\.0+)?Z?$/, "$1");
}

/** A sort key that keeps equal-within-tolerance values next to each other. */
function key(v: Value): string {
  if (typeof v === "number") return `n:${v.toFixed(2).padStart(24, "0")}`;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  if (Number.isFinite(n)) return `n:${n.toFixed(2).padStart(24, "0")}`;
  return v === null ? "null" : `s:${normalizeText(v)}`;
}

function sameRows(gold: Value[][], got: Value[][]): boolean {
  const order = (rows: Value[][]) =>
    [...rows].sort((a, b) => {
      const ka = a.map(key).join("\u0000");
      const kb = b.map(key).join("\u0000");
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  const [g, r] = [order(gold), order(got)];
  return g.every((row, i) => row.every((v, j) => same(v, r[i]?.[j] ?? null)));
}

export function contains(result: Result, gold: Result): boolean {
  if (result.rows.length !== gold.rows.length) return false;
  const width = gold.columns.length;
  if (result.columns.length < width) return false;
  const column = (rows: Value[][], j: number) => rows.map((r) => [r[j] ?? null]);
  // Result columns that could stand for each gold column, judged on their values alone.
  const candidates = Array.from({ length: width }, (_, j) =>
    result.columns
      .map((_, k) => k)
      .filter((k) => sameRows(column(gold.rows, j), column(result.rows, k))),
  );
  // Try every assignment of distinct result columns; queries have a handful of columns.
  const pick = (j: number, used: number[]): boolean => {
    if (j === width) {
      return sameRows(
        gold.rows,
        result.rows.map((row) => used.map((k) => row[k] ?? null)),
      );
    }
    return (candidates[j] ?? []).some((k) => !used.includes(k) && pick(j + 1, [...used, k]));
  };
  return pick(0, []);
}
