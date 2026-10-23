import { describe, expect, test } from "bun:test";
import type { SemanticModel } from "../model.ts";
import { ir, metric, salesModel } from "../testing/index.ts";
import { validateModel } from "../validate.ts";
import { dedupe } from "./dedupe.ts";
import { DEFAULT_PRUNE_POLICY, prune } from "./prune.ts";

const ids = (m: SemanticModel) => m.metrics.map((x) => x.id);

describe("prune", () => {
  test("the default policy keeps everything that isn't deprecated", () => {
    const input = salesModel();
    const out = prune(input);
    expect(out.removed).toEqual([]);
    expect(out.model).toEqual(input);
  });

  test("drops deprecated metrics unless something depends on them", () => {
    const m = salesModel();
    m.metrics.push(
      metric("old_revenue", "Old Revenue", ir.ref("sales_amount"), {
        certification: { status: "deprecated" },
      }),
      metric("old_qty", "Old Qty", ir.ref("sales_qty"), {
        certification: { status: "deprecated" },
      }),
      metric("uses_old_qty", "Uses Old Qty", ir.ref("old_qty")),
    );
    const out = prune(m, DEFAULT_PRUNE_POLICY);
    expect(out.removed).toEqual([
      {
        kind: "pruned",
        level: "info",
        code: "prune.deprecated",
        object: { type: "metric", id: "old_revenue", name: "Old Revenue" },
        message: "deprecated in the source",
      },
    ]);
    expect(ids(out.model)).toContain("old_qty");
  });

  test("drop_hidden_unreferenced drops hidden metrics nothing uses", () => {
    const m = salesModel();
    m.metrics.find((x) => x.id === "sales_qty")!.hidden = true; // used by another metric: kept
    const out = prune(m, { ...DEFAULT_PRUNE_POLICY, drop_hidden_unreferenced: true });
    expect(out.removed.map((r) => `${r.code} ${r.object.id}`)).toEqual([
      "prune.hidden_unreferenced sales_amount_12m_average",
    ]);
  });

  test("min_usage drops low-usage metrics but never certified ones or ones with unknown usage", () => {
    const m = salesModel();
    m.metrics.find((x) => x.id === "count_customers")!.usage = { views: 1, queries: 1 };
    m.metrics.find((x) => x.id === "margin")!.usage = { views: 2 };
    const out = prune(m, { ...DEFAULT_PRUNE_POLICY, min_usage: 3 });
    // margin is low too, but margin_pct depends on it
    expect(out.removed.map((r) => `${r.code} ${r.object.id}`)).toEqual([
      "prune.low_usage count_customers",
    ]);
  });

  test("max_metrics keeps the best-ranked plus everything pinned and their dependencies", () => {
    const out = prune(salesModel(), { ...DEFAULT_PRUNE_POLICY, max_metrics: 1 });
    // sales_amount ranks first (certified); visuals and the verified query pin sales_amount_ly.
    expect(ids(out.model)).toEqual(["sales_amount", "sales_amount_ly"]);
    expect(out.removed).toHaveLength(14);
    expect(new Set(out.removed.map((r) => r.code))).toEqual(new Set(["prune.max_metrics"]));
    expect(validateModel(out.model)).toEqual([]);
  });

  test("drops variant links to removed metrics, keeping the model valid", () => {
    const m = dedupe(salesModel());
    m.metrics.find((x) => x.id === "sales_amount_ytd_ly")!.certification = { status: "deprecated" };
    const out = prune(m);
    expect(
      out.model.metrics.find((x) => x.id === "sales_amount")?.variants.map((v) => v.kind),
    ).toEqual(["delta_ly", "ly", "pct_delta_ly", "ytd"]);
    expect(validateModel(out.model)).toEqual([]);
  });
});
