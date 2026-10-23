import { describe, expect, test } from "bun:test";
import type { MetricExpr } from "./ir.ts";
import type { SemanticModel } from "./model.ts";
import { ir, metric, salesModel } from "./testing/index.ts";
import { assertValidModel, ModelValidationError, validateModel } from "./validate.ts";

/** Applies `change` to a fresh Sales model and returns the issue codes at each path. */
function issuesAfter(change: (m: SemanticModel) => void) {
  const m = salesModel();
  change(m);
  return validateModel(m).map((i) => `${i.severity} ${i.code} ${i.path}`);
}

function withMetric(ir: MetricExpr) {
  return issuesAfter((m) => {
    m.metrics.push(metric("probe", "Probe", ir));
  });
}

describe("validateModel", () => {
  test("the Sales model is valid", () => {
    expect(validateModel(salesModel())).toEqual([]);
    expect(assertValidModel(salesModel())).toEqual([]);
  });

  test("required fields and ID format", () => {
    expect(
      issuesAfter((m) => {
        (m as { schema_version: number }).schema_version = 2;
        m.id = "Sales Model";
        m.name = " ";
        m.metrics[0]!.id = "Sales-Qty";
      }),
    ).toEqual([
      "error schema_version $.schema_version",
      "error id_format $.id",
      "error required $.name",
      "error id_format $.metrics[0].id",
      // sales_qty_by_delivery_date still refers to the old ID
      "error broken_ref $.metrics[13].ir.of.metric",
    ]);
  });

  test("duplicate IDs", () => {
    expect(
      issuesAfter((m) => {
        m.datasets[0]!.fields.push({ ...m.datasets[0]!.fields[0]! });
      }),
    ).toEqual(["error duplicate_id $.datasets[0].fields[8].id"]);
  });

  test("broken references", () => {
    expect(
      issuesAfter((m) => {
        m.relationships[0]!.to_columns = ["nope"];
        m.datasets[1]!.primary_key = ["missing"];
        m.verified_queries[0]!.metrics = ["ghost"];
        m.datasets[0]!.binding = { status: "bound", datasource: "nowhere", table: "sales" };
      }),
    ).toEqual([
      "error broken_ref $.datasets[0].binding.datasource",
      "error broken_ref $.datasets[1].primary_key",
      "error broken_ref $.relationships[0].to",
      "error broken_ref $.verified_queries[0].metrics[0]",
    ]);
  });

  test("bindings", () => {
    expect(
      issuesAfter((m) => {
        m.datasets[1]!.binding = { status: "bound" };
        m.datasets[1]!.fields[0]!.binding = { status: "bi_only", column: "x" };
      }),
    ).toEqual([
      "error binding_location $.datasets[1].binding",
      "warning binding_location $.datasets[1].fields[0].binding",
    ]);
  });

  test("IR field references must be <dataset>.<field> and exist", () => {
    expect(withMetric(ir.sum("sales", ir.field("sales.nope" as const)))).toEqual([
      "error broken_ref $.metrics[16].ir.expr.field",
    ]);
    expect(withMetric(ir.sum("sales", { op: "field", field: "quantity" as "a.b" }))).toEqual([
      "error field_ref_format $.metrics[16].ir.expr.field",
    ]);
    expect(withMetric(ir.countRows("ghost"))).toEqual([
      "error broken_ref $.metrics[16].ir.dataset",
    ]);
  });

  test("relative_period needs a known period and start ≤ end", () => {
    const sum = (filter: unknown): MetricExpr =>
      ({ ...ir.sum("sales", ir.field("sales.quantity")), filter }) as MetricExpr;
    const recent = { op: "relative_period", field: "calendar.date", period: "day" };
    expect(withMetric(sum({ ...recent, start: -30, end: -1 }))).toEqual([]);
    expect(withMetric(sum({ ...recent, start: 0, end: -1 }))).toEqual([
      "error ir_shape $.metrics[16].ir.filter.start",
    ]);
    expect(withMetric(sum({ ...recent, period: "hour", start: -1, end: -1 }))).toEqual([
      "error ir_shape $.metrics[16].ir.filter.period",
    ]);
  });

  test("aggregate shape", () => {
    expect(
      withMetric({
        op: "aggregate",
        agg: "count_rows",
        dataset: "sales",
        expr: ir.field("sales.quantity"),
      }),
    ).toEqual(["error ir_shape $.metrics[16].ir.expr"]);
    expect(withMetric({ op: "aggregate", agg: "sum", dataset: "sales" })).toEqual([
      "error ir_shape $.metrics[16].ir",
    ]);
    expect(
      withMetric({
        op: "aggregate",
        agg: "percentile",
        dataset: "sales",
        expr: ir.field("sales.quantity"),
        p: 1.5,
      }),
    ).toEqual(["error ir_shape $.metrics[16].ir.p"]);
    expect(
      withMetric({
        op: "aggregate",
        agg: "median" as "sum",
        dataset: "sales",
        expr: ir.field("sales.quantity"),
      }),
    ).toEqual([]);
    expect(
      withMetric({
        op: "aggregate",
        agg: "mode" as "sum",
        dataset: "sales",
        expr: ir.field("sales.quantity"),
      }),
    ).toEqual(["error ir_agg $.metrics[16].ir.agg"]);
  });

  test("row level and metric level don't mix", () => {
    // a metric reference inside a row-level expression
    expect(withMetric(ir.sum("sales", ir.ref("sales_qty") as never))).toEqual([
      "error ir_level $.metrics[16].ir.expr",
    ]);
    // a bare field at metric level
    expect(withMetric(ir.field("sales.quantity") as never)).toEqual([
      "error ir_op $.metrics[16].ir",
    ]);
  });

  test("selected_metric only inside calculation items", () => {
    expect(withMetric({ op: "selected_metric" })).toEqual([
      "error ir_selected_metric $.metrics[16].ir",
    ]);
  });

  test("time transforms", () => {
    const t = (transform: object) =>
      withMetric({
        op: "time",
        time_field: "calendar.date",
        transform: transform as never,
        of: ir.ref("sales_qty"),
      });
    expect(t({ kind: "shift", period: "year", offset: 0 })).toEqual([
      "error ir_shape $.metrics[16].ir.transform.offset",
    ]);
    expect(t({ kind: "rolling", period: "month", count: -3 })).toEqual([
      "error ir_shape $.metrics[16].ir.transform.count",
    ]);
    expect(t({ kind: "to_date", period: "year", year_end: "06-30" })).toEqual([]);
    expect(t({ kind: "to_date", period: "year", year_end: "6/30" })).toEqual([
      "error ir_shape $.metrics[16].ir.transform.year_end",
    ]);
    expect(t({ kind: "to_date", period: "fortnight" })).toEqual([
      "error ir_shape $.metrics[16].ir.transform.period",
    ]);
  });

  test("predicates and literals", () => {
    const filtered = (predicate: object) =>
      withMetric({
        op: "in_context",
        modifiers: [{ op: "set_filter", predicate: predicate as never, mode: "replace" }],
        of: ir.ref("sales_qty"),
      });
    expect(filtered({ op: "in", field: "product.color", values: [] })).toEqual([
      "error ir_shape $.metrics[16].ir.modifiers[0].predicate.values",
    ]);
    expect(filtered({ op: "and", args: [ir.eq("product.color", "Red")] })).toEqual([
      "error ir_shape $.metrics[16].ir.modifiers[0].predicate.args",
    ]);
    expect(
      filtered({
        op: "compare",
        field: "calendar.date",
        cmp: "gte",
        value: { op: "literal", value: "2024-1-1", datatype: "date" },
      }),
    ).toEqual(["error ir_literal $.metrics[16].ir.modifiers[0].predicate.value.value"]);
    expect(
      filtered({
        op: "compare",
        field: "sales.quantity",
        cmp: "gte",
        value: { op: "literal", value: Number.NaN },
      }),
    ).toEqual(["error ir_literal $.metrics[16].ir.modifiers[0].predicate.value.value"]);
    expect(filtered({ op: "opaque", reason: "" })).toEqual([
      "error required $.metrics[16].ir.modifiers[0].predicate.reason",
    ]);
    expect(
      filtered({
        op: "compare",
        field: "store.store_code",
        cmp: "eq",
        value: { op: "current_user", attribute: "email" },
      }),
    ).toEqual([]);
  });

  test("metric-level conditions in if", () => {
    expect(
      withMetric({
        op: "if",
        condition: {
          op: "compare_values",
          left: ir.ref("margin"),
          cmp: "gt",
          right: { op: "literal", value: 0 },
        },
        when_true: ir.ref("margin"),
      }),
    ).toEqual([]);
  });

  test("metric reference cycles", () => {
    expect(
      issuesAfter((m) => {
        m.metrics.push(
          metric("a", "A", ir.ref("b")),
          metric("b", "B", ir.subtract(ir.ref("sales_qty"), ir.ref("a"))),
        );
      }),
    ).toEqual(["error metric_cycle $.metrics[16].ir"]);
  });

  test("presentation references", () => {
    expect(
      issuesAfter((m) => {
        const page = m.presentation!.reports[0]!.pages[0]!;
        page.visuals[1]!.measures.push({ metric: "ghost" });
        page.visuals[1]!.dimensions.push("product.flavour");
        page.slicers[0]!.field = "calendar.week";
      }),
    ).toEqual([
      "error broken_ref $.presentation.reports[0].pages[0].slicers[0].field",
      "error broken_ref $.presentation.reports[0].pages[0].visuals[1].measures[2].metric",
      "error broken_ref $.presentation.reports[0].pages[0].visuals[1].dimensions[1]",
    ]);
  });

  test("assertValidModel throws with every error", () => {
    const m = salesModel();
    m.metrics.push(metric("probe", "Probe", ir.countRows("ghost")));
    expect(() => assertValidModel(m)).toThrow(ModelValidationError);
  });

  test("malformed runtime input is reported, never thrown", () => {
    const cases: Array<[string, (m: Record<string, unknown>) => void, string]> = [
      [
        "null metric",
        (m) => (m["metrics"] as unknown[]).push(null),
        "error required $.metrics[16]",
      ],
      [
        "fields not a list",
        (m) => ((m["datasets"] as Record<string, unknown>[])[0]!["fields"] = "Quantity"),
        "error required $.datasets[0].fields",
      ],
      [
        "null binding",
        (m) => ((m["datasets"] as Record<string, unknown>[])[0]!["binding"] = null),
        "error required $.datasets[0].binding",
      ],
      [
        "missing variants",
        (m) => delete (m["metrics"] as Record<string, unknown>[])[0]!["variants"],
        "error required $.metrics[0].variants",
      ],
      [
        "native query without text",
        (m) =>
          ((m["metrics"] as Record<string, unknown>[])[0]!["native_query"] = { language: "sql" }),
        "error required $.metrics[0].native_query.text",
      ],
      ["no security", (m) => delete m["security"], "error required $.security"],
    ];
    for (const [, change, expected] of cases) {
      const m = salesModel() as unknown as Record<string, unknown>;
      change(m);
      let issues: string[] = [];
      expect(() => {
        issues = validateModel(m as unknown as SemanticModel).map(
          (i) => `${i.severity} ${i.code} ${i.path}`,
        );
      }).not.toThrow();
      expect(issues).toEqual([expected]);
    }
    expect(validateModel(null as unknown as SemanticModel).map((i) => i.path)).toEqual(["$"]);
  });

  test("percentile p must be a number in [0, 1], NaN included", () => {
    expect(
      withMetric({
        op: "aggregate",
        agg: "percentile",
        dataset: "sales",
        expr: ir.field("sales.quantity"),
        p: Number.NaN,
      }),
    ).toEqual(["error ir_shape $.metrics[16].ir.p"]);
  });

  test("enum values", () => {
    expect(
      issuesAfter((m) => {
        m.metrics[0]!.certification = { status: "gold" as "certified" };
        m.relationships[0]!.cardinality = "1:n" as "unknown";
        m.datasets[0]!.fields[0]!.datatype = "int" as "integer";
      }),
    ).toEqual([
      "error enum $.datasets[0].fields[0].datatype",
      "error enum $.relationships[0].cardinality",
      "error enum $.metrics[0].certification.status",
    ]);
  });

  test("no personal data or secrets in owners, roles and data sources", () => {
    expect(
      issuesAfter((m) => {
        m.metrics[0]!.owner = { team: "Finance", email: "someone@example.com" } as never;
        (m.security.roles[0] as unknown as Record<string, unknown>)["members"] = [
          "someone@example.com",
        ];
        m.datasources[0]!.host = "user:pw@db.example.com";
        (m.datasources[0] as unknown as Record<string, unknown>)["password"] = "x";
      }),
    ).toEqual([
      "error unknown_key $.datasources[0].password",
      "error secret_in_host $.datasources[0].host",
      "error unknown_key $.metrics[0].owner.email",
      "error unknown_key $.security.roles[0].members",
    ]);
  });
});
