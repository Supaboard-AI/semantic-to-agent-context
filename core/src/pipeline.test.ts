import { describe, expect, test } from "bun:test";
import { coverageReport, type NormalizeResult } from "./driver.ts";
import { MergeError } from "./passes/merge.ts";
import { buildContext } from "./pipeline.ts";
import { ir, metric, model, salesModel } from "./testing/index.ts";
import { ModelValidationError } from "./validate.ts";

function result(m = salesModel()): NormalizeResult {
  return {
    model: m,
    report: coverageReport(m, [
      {
        kind: "blocker",
        level: "warning",
        code: "pbi.import_mode",
        object: { type: "dataset", id: "sales", name: "Sales" },
        message: "Import mode: the data lives in Power BI",
      },
    ]),
  };
}

describe("buildContext", () => {
  test("runs prune, dedupe and definitions per model, then merge and conflicts", () => {
    const m = salesModel();
    m.metrics.push(
      metric("legacy", "Legacy", ir.ref("sales_qty"), { certification: { status: "deprecated" } }),
    );
    const { context, coverage, warnings } = buildContext([
      result(m),
      result(model("empty", "metabase")),
    ]);

    expect(context.models.map((x) => x.id)).toEqual(["empty", "sales"]);
    const sales = context.models[1]!;
    expect(sales.metrics.map((x) => x.id)).not.toContain("legacy");
    expect(sales.metrics.every((x) => x.definition_en !== undefined)).toBe(true);
    expect(sales.metrics.find((x) => x.id === "sales_amount")?.variants).toHaveLength(5);
    expect(warnings).toEqual([]);

    expect(coverage.map((c) => c.source)).toEqual(["empty", "sales"]);
    expect(coverage[1]!.counts.metrics).toBe(16);
    expect(coverage[1]!.entries.map((e) => `${e.kind} ${e.code}`)).toEqual([
      "blocker pbi.import_mode",
      "pruned prune.deprecated",
    ]);
  });

  test("passes prune options through", () => {
    const { context } = buildContext([result()], { prune: { max_metrics: 1 } });
    expect(context.models[0]!.metrics.map((x) => x.id)).toEqual([
      "sales_amount",
      "sales_amount_ly",
    ]);
  });

  test("stops on an invalid driver model", () => {
    const m = salesModel();
    m.metrics.push(metric("broken", "Broken", ir.ref("ghost")));
    expect(() => buildContext([result(m)])).toThrow(ModelValidationError);
  });

  test("stops on duplicate source IDs", () => {
    expect(() => buildContext([result(), result()])).toThrow(MergeError);
  });

  test("is deterministic regardless of input order", () => {
    const a = buildContext([result(), result(model("empty", "metabase"))]);
    const b = buildContext([result(model("empty", "metabase")), result()]);
    expect(b).toEqual(a);
  });
});
