import { describe, expect, test } from "bun:test";
import {
  type ContextModifier,
  collectIrRefs,
  type IR_CONTEXT_MODIFIERS,
  IR_METRIC_OPS,
  IR_PREDICATE_OPS,
  IR_ROW_OPS,
  type IR_TIME_TRANSFORMS,
  type IrNode,
  irStatus,
  type MetricExpr,
  mapIrRefs,
  type Predicate,
  type RowExpr,
  type TimeTransform,
  visitIr,
} from "./ir.ts";
import { ir } from "./testing/index.ts";

const redSalesLy: MetricExpr = {
  op: "time",
  time_field: "calendar.date",
  transform: { kind: "shift", period: "year", offset: -1 },
  of: {
    op: "in_context",
    modifiers: [
      { op: "set_filter", predicate: ir.eq("product.color", "Red"), mode: "replace" },
      {
        op: "remove_filters",
        scope: "dataset_except",
        dataset: "store",
        except: ["store.store_code"],
      },
    ],
    of: ir.divide(ir.ref("margin"), ir.sum("sales", ir.field("sales.quantity"))),
  },
};

describe("visitIr", () => {
  test("visits every node depth-first with its path", () => {
    const seen: string[] = [];
    visitIr(redSalesLy, (node: IrNode, path) => {
      seen.push(`${path} ${node.op}`);
    });
    expect(seen).toEqual([
      "$ time",
      "$.of in_context",
      "$.of.modifiers[0] set_filter",
      "$.of.modifiers[0].predicate compare",
      "$.of.modifiers[0].predicate.value literal",
      "$.of.modifiers[1] remove_filters",
      "$.of.of divide",
      "$.of.of.numerator metric",
      "$.of.of.denominator aggregate",
      "$.of.of.denominator.expr field",
    ]);
  });
});

describe("collectIrRefs", () => {
  test("finds fields, metrics, datasets and parameters", () => {
    const refs = collectIrRefs(redSalesLy);
    expect([...refs.fields].sort()).toEqual([
      "calendar.date",
      "product.color",
      "sales.quantity",
      "store.store_code",
    ]);
    expect([...refs.metrics]).toEqual(["margin"]);
    expect([...refs.datasets].sort()).toEqual(["sales", "store"]);
    expect([...collectIrRefs({ op: "parameter", parameter: "fx_rate" }).parameters]).toEqual([
      "fx_rate",
    ]);
  });
});

describe("mapIrRefs", () => {
  test("rewrites references without touching the input", () => {
    const before = structuredClone(redSalesLy);
    const mapped = mapIrRefs(redSalesLy, {
      field: (f) => `F(${f})`,
      metric: (m) => `M(${m})`,
      dataset: (d) => `D(${d})`,
    });
    expect(redSalesLy).toEqual(before);
    const refs = collectIrRefs(mapped);
    expect([...refs.fields].sort()).toEqual([
      "F(calendar.date)",
      "F(product.color)",
      "F(sales.quantity)",
      "F(store.store_code)",
    ]);
    expect([...refs.metrics]).toEqual(["M(margin)"]);
    expect([...refs.datasets].sort()).toEqual(["D(sales)", "D(store)"]);
  });
});

describe("irStatus", () => {
  test("complete, partial and opaque", () => {
    expect(irStatus(redSalesLy)).toBe("complete");
    expect(irStatus(ir.opaque("x"))).toBe("opaque");
    expect(irStatus(ir.divide(ir.ref("a"), ir.opaque("x")))).toBe("partial");
  });
});

test("op lists have no duplicates", () => {
  for (const list of [IR_METRIC_OPS, IR_ROW_OPS, IR_PREDICATE_OPS]) {
    expect(new Set(list).size).toBe(list.length);
  }
});

// Compile-time drift guards: each runtime op list must equal its type's discriminants exactly,
// so the IR spec (which is checked against the lists) can't miss a construct.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;
export type IrListsMatchTypes = [
  Assert<Equal<MetricExpr["op"], (typeof IR_METRIC_OPS)[number]>>,
  Assert<Equal<RowExpr["op"], (typeof IR_ROW_OPS)[number]>>,
  Assert<Equal<Predicate["op"], (typeof IR_PREDICATE_OPS)[number]>>,
  Assert<Equal<ContextModifier["op"], (typeof IR_CONTEXT_MODIFIERS)[number]>>,
  Assert<Equal<TimeTransform["kind"], (typeof IR_TIME_TRANSFORMS)[number]>>,
];
