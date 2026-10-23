import { describe, expect, test } from "bun:test";
import type { SemanticModel } from "../model.ts";
import { column, dataset, ir, metric, model, salesModel } from "../testing/index.ts";
import { conflicts, normalizeTerm } from "./conflicts.ts";
import { MergeError, merge } from "./merge.ts";

/** A Metabase model over the same warehouse table as the Sales model's `sales` dataset. */
function warehouseModel(): SemanticModel {
  const bound = (column: string) => ({
    status: "bound" as const,
    datasource: "contoso",
    table: "SALES",
    column,
  });
  return model("warehouse", "metabase", {
    name: "Warehouse",
    datasources: [
      {
        id: "contoso",
        name: "Contoso",
        kind: "sqlserver",
        database: "Contoso",
        schema: "dbo",
        mode: "live",
      },
    ],
    datasets: [
      dataset(
        "orders",
        "Orders",
        [
          column("qty", "Qty", "integer", { binding: bound("quantity") }),
          column("price", "Price", "decimal", { binding: bound("net_price") }),
          column("cost", "Cost", "decimal", { binding: bound("unit_cost") }),
          column("units", "Units", "integer"),
        ],
        { binding: { status: "bound", datasource: "contoso", table: "SALES" } },
      ),
    ],
    metrics: [
      metric(
        "revenue",
        "Revenue",
        ir.sum("orders", {
          op: "multiply",
          args: [ir.field("orders.qty"), ir.field("orders.price")],
        }),
        {
          ai_context: { synonyms: ["Sales Amount", "Turnover"], examples: [] },
        },
      ),
      metric(
        "margin",
        "Margin",
        ir.sum("orders", {
          op: "subtract",
          args: [ir.field("orders.price"), ir.field("orders.cost")],
        }),
      ),
      metric("sales_qty", "Sales Qty", ir.sum("orders", ir.field("orders.units"))),
      metric("margin_ratio", "Margin %", ir.divide(ir.ref("margin"), ir.ref("revenue"))),
    ],
  });
}

describe("merge", () => {
  test("sorts models and finds datasets bound to the same physical table", () => {
    const ctx = merge([warehouseModel(), salesModel()]);
    expect(ctx.models.map((m) => m.id)).toEqual(["sales", "warehouse"]);
    expect(ctx.shared_entities).toEqual([
      {
        physical: "sqlserver:contoso.dbo.sales",
        datasets: [
          { model: "sales", id: "sales" },
          { model: "warehouse", id: "orders" },
        ],
      },
    ]);
  });

  test("rejects duplicate model IDs", () => {
    expect(() => merge([salesModel(), salesModel()])).toThrow(MergeError);
  });
});

describe("conflicts", () => {
  test("compares same-named metrics across models by physical definition", () => {
    const ctx = conflicts(merge([salesModel(), warehouseModel()]));
    expect(
      ctx.conflicts.map((c) => [c.term, c.status, c.metrics.map((m) => `${m.model}/${m.id}`)]),
    ).toEqual([
      // the warehouse margin leaves out quantity
      ["margin", "differ", ["sales/margin", "warehouse/margin"]],
      // referenced metrics are inlined before comparing, so the ratio inherits the difference
      ["margin %", "differ", ["sales/margin_pct", "warehouse/margin_ratio"]],
      // same IR over the same columns, matched through the warehouse metric's synonym
      ["sales amount", "agree", ["sales/sales_amount", "warehouse/revenue"]],
      // the warehouse side uses an unbound column, so it can't be compared
      ["sales qty", "unknown", ["sales/sales_qty", "warehouse/sales_qty"]],
    ]);
  });

  test("metrics that use parameters can't be compared", () => {
    const a = salesModel();
    const b = warehouseModel();
    for (const m of [a, b]) {
      m.parameters.push({
        id: "discount",
        name: "Discount",
        kind: "value",
        datatype: "decimal",
        allowed_values: [],
        choices: [],
      });
    }
    a.metrics.push(
      metric("net", "Net", {
        op: "multiply",
        args: [ir.ref("sales_amount"), { op: "parameter", parameter: "discount" }],
      }),
    );
    b.metrics.push(
      metric("net", "Net", {
        op: "multiply",
        args: [ir.ref("revenue"), { op: "parameter", parameter: "discount" }],
      }),
    );
    const net = conflicts(merge([a, b])).conflicts.find((c) => c.term === "net");
    expect(net?.status).toBe("unknown");
  });

  test("a single model never conflicts with itself", () => {
    expect(conflicts(merge([salesModel()])).conflicts).toEqual([]);
  });

  test("normalizeTerm", () => {
    expect(normalizeTerm("  Sales Amount  (Δ LY) ")).toBe("sales amount ly");
    expect(normalizeTerm("Margin %")).toBe("margin %");
    expect(normalizeTerm("Crème")).toBe("creme");
  });
});
