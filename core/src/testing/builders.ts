/**
 * Terse builders for canonical-model objects, with the always-present lists filled in. For tests
 * and saved-sample harnesses; drivers may use them too.
 */
import type { FieldRef } from "../ids.ts";
import type { MetricExpr, Predicate, RowExpr, TimeTransform, ValueNode } from "../ir.ts";
import {
  type Dataset,
  type Datatype,
  type Field,
  type Metric,
  SCHEMA_VERSION,
  type SemanticModel,
} from "../model.ts";
import type { PlatformId } from "../platforms.ts";

export function model(
  id: string,
  platform: PlatformId,
  rest: Partial<Omit<SemanticModel, "id" | "platform" | "schema_version">> = {},
): SemanticModel {
  return {
    schema_version: SCHEMA_VERSION,
    id,
    platform,
    name: id,
    datasources: [],
    datasets: [],
    relationships: [],
    metrics: [],
    named_filters: [],
    parameters: [],
    calculation_groups: [],
    verified_queries: [],
    security: { roles: [] },
    custom_extensions: [],
    ...rest,
  };
}

export function dataset(
  id: string,
  name: string,
  fields: Field[],
  rest: Partial<Omit<Dataset, "id" | "name" | "fields">> = {},
): Dataset {
  return {
    id,
    name,
    role: "unknown",
    primary_key: [],
    unique_keys: [],
    fields,
    hierarchies: [],
    hidden: false,
    binding: { status: "unbound" },
    expressions: [],
    tags: [],
    ...rest,
  };
}

export function column(
  id: string,
  name: string,
  datatype: Datatype,
  rest: Partial<Omit<Field, "id" | "name" | "datatype">> = {},
): Field {
  return {
    id,
    name,
    kind: "column",
    datatype,
    expressions: [],
    hidden: false,
    binding: { status: "unbound" },
    ...rest,
  };
}

export function metric(
  id: string,
  name: string,
  ir: MetricExpr,
  rest: Partial<Omit<Metric, "id" | "name" | "ir">> = {},
): Metric {
  return {
    id,
    name,
    hidden: false,
    expressions: [],
    ir,
    null_semantics: "sql",
    variants: [],
    tags: [],
    ...rest,
  };
}

// ── IR shorthands ───────────────────────────────────────────────────────────────────────────

export const ir = {
  field: (field: FieldRef): RowExpr => ({ op: "field", field }),
  lit: (value: string | number | boolean | null): ValueNode & RowExpr => ({
    op: "literal",
    value,
  }),
  sum: (dataset: string, expr: RowExpr): MetricExpr => ({
    op: "aggregate",
    agg: "sum",
    dataset,
    expr,
  }),
  countRows: (dataset: string): MetricExpr => ({ op: "aggregate", agg: "count_rows", dataset }),
  countDistinct: (dataset: string, field: FieldRef): MetricExpr => ({
    op: "aggregate",
    agg: "count_distinct",
    dataset,
    expr: { op: "field", field },
  }),
  /** DAX `DISTINCTCOUNT`: distinct non-empty values, plus one when any row is empty. */
  distinctCountWithBlank: (dataset: string, field: FieldRef): MetricExpr => ({
    op: "add",
    args: [
      { op: "aggregate", agg: "count_distinct", dataset, expr: { op: "field", field } },
      {
        op: "if",
        condition: {
          op: "compare_values",
          left: { op: "aggregate", agg: "count_rows", dataset, filter: { op: "is_null", field } },
          cmp: "gt",
          right: { op: "literal", value: 0 },
        },
        when_true: { op: "literal", value: 1 },
        when_false: { op: "literal", value: 0 },
      },
    ],
  }),
  ref: (metric: string): MetricExpr => ({ op: "metric", metric }),
  divide: (numerator: MetricExpr, denominator: MetricExpr): MetricExpr => ({
    op: "divide",
    numerator,
    denominator,
    on_zero: "null",
  }),
  subtract: (...args: MetricExpr[]): MetricExpr => ({ op: "subtract", args }),
  time: (time_field: FieldRef, transform: TimeTransform, of: MetricExpr): MetricExpr => ({
    op: "time",
    time_field,
    transform,
    of,
  }),
  eq: (field: FieldRef, value: string | number | boolean): Predicate => ({
    op: "compare",
    field,
    cmp: "eq",
    value: { op: "literal", value },
  }),
  opaque: (reason: string): MetricExpr => ({ op: "opaque", reason }),
};
