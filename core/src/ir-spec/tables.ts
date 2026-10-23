/**
 * Translation tables for the spec. They are typed records, so the compiler rejects an
 * aggregation or function without a row (docs/plans/ir-spec.md §2).
 */
import type { Aggregation, ScalarFunction } from "../ir.ts";

export interface TranslationRow {
  meaning: string;
  sql: string;
  mongodb: string;
  note?: string;
}

export const AGGREGATION_TABLE: Record<Aggregation, TranslationRow> = {
  sum: { meaning: "Total", sql: "`SUM(x)`", mongodb: "`$sum`" },
  avg: {
    meaning: "Mean of the non-empty values",
    sql: "`AVG(x)`",
    mongodb: "`$avg`",
    note: "Cast integers to decimal first where `AVG` truncates (SQL Server)",
  },
  min: { meaning: "Smallest value", sql: "`MIN(x)`", mongodb: "`$min`" },
  max: { meaning: "Largest value", sql: "`MAX(x)`", mongodb: "`$max`" },
  count: {
    meaning: "Number of non-empty values",
    sql: "`COUNT(x)`",
    mongodb: "`$sum: { $cond: [{ $ne: [{ $ifNull: [x, null] }, null] }, 1, 0] }`",
  },
  count_rows: {
    meaning: "Number of rows (no `expr`)",
    sql: "`COUNT(*)`",
    mongodb: "`$sum: 1`",
    note: "Under `dax_blank`, no rows gives empty, not 0",
  },
  count_distinct: {
    meaning: "Number of distinct non-empty values",
    sql: "`COUNT(DISTINCT x)`",
    mongodb: "`$addToSet`, then `$size` after removing `null`",
  },
  median: {
    meaning: "Middle value (interpolated)",
    sql: "`PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x)`; `MEDIAN(x)` in Snowflake, Oracle, Databricks",
    mongodb: '`$median: { input: x, method: "approximate" }`',
    note: "MongoDB 7.0+, approximate only",
  },
  percentile: {
    meaning: "Value at fraction `p` (0–1), interpolated",
    sql: "`PERCENTILE_CONT(p) WITHIN GROUP (ORDER BY x)`",
    mongodb:
      '`$percentile: { input: x, p: [p], method: "approximate" }`, then `$arrayElemAt: [..., 0]`',
    note: "MongoDB 7.0+, approximate only",
  },
  stddev_samp: {
    meaning: "Sample standard deviation",
    sql: "`STDDEV_SAMP(x)`; `STDEV(x)` in SQL Server",
    mongodb: "`$stdDevSamp`",
  },
  stddev_pop: {
    meaning: "Population standard deviation",
    sql: "`STDDEV_POP(x)`; `STDEVP(x)` in SQL Server",
    mongodb: "`$stdDevPop`",
  },
  var_samp: {
    meaning: "Sample variance",
    sql: "`VAR_SAMP(x)`; `VAR(x)` in SQL Server",
    mongodb: "`$stdDevSamp` in `$group`, then `$pow: [s, 2]` in a later stage",
  },
  var_pop: {
    meaning: "Population variance",
    sql: "`VAR_POP(x)`; `VARP(x)` in SQL Server",
    mongodb: "`$stdDevPop` in `$group`, then `$pow: [s, 2]` in a later stage",
  },
};

export const FUNCTION_TABLE: Record<ScalarFunction, TranslationRow> = {
  abs: { meaning: "Absolute value", sql: "`ABS(x)`", mongodb: "`$abs`" },
  ceiling: {
    meaning: "Round up to an integer",
    sql: "`CEIL(x)` / `CEILING(x)`",
    mongodb: "`$ceil`",
  },
  coalesce: {
    meaning: "First non-empty argument",
    sql: "`COALESCE(a, b, ...)`",
    mongodb: "`$ifNull: [a, b, ...]`",
    note: "More than two arguments needs MongoDB 5.0+",
  },
  exp: { meaning: "e to the power x", sql: "`EXP(x)`", mongodb: "`$exp`" },
  floor: { meaning: "Round down to an integer", sql: "`FLOOR(x)`", mongodb: "`$floor`" },
  ln: { meaning: "Natural logarithm", sql: "`LN(x)`; `LOG(x)` in SQL Server", mongodb: "`$ln`" },
  log10: {
    meaning: "Base-10 logarithm",
    sql: "`LOG10(x)`; `LOG(x)` in Postgres",
    mongodb: "`$log10`",
  },
  max_of: {
    meaning: "Larger of the arguments",
    sql: "`GREATEST(a, b)`",
    mongodb: "`$max: [a, b]`",
    note: "Dialects differ on empty arguments; `$max` ignores `null`",
  },
  min_of: {
    meaning: "Smaller of the arguments",
    sql: "`LEAST(a, b)`",
    mongodb: "`$min: [a, b]`",
    note: "Dialects differ on empty arguments; `$min` ignores `null`",
  },
  mod: { meaning: "Remainder of a ÷ b", sql: "`MOD(a, b)` or `a % b`", mongodb: "`$mod: [a, b]`" },
  power: { meaning: "a to the power b", sql: "`POWER(a, b)`", mongodb: "`$pow: [a, b]`" },
  round: {
    meaning: "Round to `n` decimals (second argument, default 0)",
    sql: "`ROUND(x, n)`",
    mongodb: "`$round: [x, n]`",
    note: "DAX rounds halves away from zero; `$round` rounds halves to even",
  },
  sign: { meaning: "-1, 0 or 1", sql: "`SIGN(x)`", mongodb: "`$cmp: [x, 0]`" },
  sqrt: { meaning: "Square root", sql: "`SQRT(x)`", mongodb: "`$sqrt`" },
  trunc: {
    meaning: "Cut to `n` decimals (default 0)",
    sql: "`TRUNC(x, n)`; `ROUND(x, n, 1)` in SQL Server",
    mongodb: "`$trunc: [x, n]`",
  },
};
