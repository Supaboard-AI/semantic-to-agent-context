import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { descendants, parseXml } from "../xml.ts";
import { parseCalc } from "./parser.ts";

/** The tree without offsets, for readable expectations. */
function tree(text: string): unknown {
  const r = parseCalc(text);
  if (!r.ok) throw new Error(r.error.message);
  return JSON.parse(
    JSON.stringify(r.value, (k, v) => (k === "start" || k === "end" ? undefined : v)),
  );
}

const ref = (name: string, scope?: string) =>
  scope === undefined ? { kind: "ref", name } : { kind: "ref", scope, name };

describe("parseCalc", () => {
  test("literals", () => {
    expect(tree("1.5")).toEqual({ kind: "number", value: 1.5 });
    expect(tree("500.")).toEqual({ kind: "number", value: 500 });
    expect(tree("'it''s'")).toEqual({ kind: "string", value: "it's" });
    expect(tree('"East"')).toEqual({ kind: "string", value: "East" });
    expect(tree("#2024-01-31#")).toEqual({ kind: "date", value: "2024-01-31" });
    expect(tree("true")).toEqual({ kind: "boolean", value: true });
    expect(tree("NULL")).toEqual({ kind: "null" });
  });

  test("every reference form", () => {
    expect(tree("[Sales]")).toEqual(ref("Sales"));
    expect(tree("[Orders].[Sales]")).toEqual(ref("Sales", "Orders"));
    expect(tree("[Parameters].[Top N]")).toEqual(ref("Top N", "Parameters"));
    expect(tree("[a]]b]")).toEqual(ref("a]b"));
  });

  test("precedence: OR < AND < NOT < comparison < + < * < ^", () => {
    expect(tree("1 + 2 * 3")).toEqual({
      kind: "binary",
      op: "+",
      left: { kind: "number", value: 1 },
      right: {
        kind: "binary",
        op: "*",
        left: { kind: "number", value: 2 },
        right: { kind: "number", value: 3 },
      },
    });
    const e = tree("[a] = 1 OR NOT [b] > 2 AND [c]") as {
      op: string;
      right: { op: string; left: { op: string } };
    };
    expect(e.op).toBe("OR");
    expect(e.right.op).toBe("AND");
    expect(e.right.left.op).toBe("NOT");
    expect(tree("[a] != 1")).toMatchObject({ op: "<>" });
    expect(tree("[a] == 1")).toMatchObject({ op: "=" });
    expect(tree("2 ^ 3 ^ 2")).toMatchObject({ op: "^", right: { op: "^" } });
  });

  test("IF, CASE, IN and calls", () => {
    expect(tree("IF [a] THEN 1 ELSEIF [b] THEN 2 ELSE 3 END")).toMatchObject({
      kind: "if",
      branches: [{ when: ref("a") }, { when: ref("b") }],
      else: { kind: "number", value: 3 },
    });
    expect(tree("CASE [r] WHEN 'E' THEN 1 WHEN 'W' THEN 2 END")).toMatchObject({
      kind: "case",
      whens: [{}, {}],
    });
    expect(tree("[r] IN ('E', 'W')")).toMatchObject({ kind: "in", values: [{}, {}] });
    expect(tree("iif([a], 1, 0)")).toMatchObject({ kind: "call", name: "IIF" });
  });

  test("LOD expressions", () => {
    expect(tree("{FIXED [c], [r] : SUM([s])}")).toMatchObject({
      kind: "lod",
      mode: "fixed",
      dims: [ref("c"), ref("r")],
    });
    expect(tree("{ INCLUDE [c] : AVG([s]) }")).toMatchObject({ kind: "lod", mode: "include" });
    expect(tree("{EXCLUDE [c] : SUM([s])}")).toMatchObject({ kind: "lod", mode: "exclude" });
    expect(tree("{FIXED : SUM([s])}")).toMatchObject({ kind: "lod", mode: "fixed", dims: [] });
    expect(tree("{SUM([s])}")).toMatchObject({ kind: "lod", mode: "fixed", dims: [] });
  });

  test("comments", () => {
    expect(tree("[a] // trailing\n + /* inline */ 1")).toMatchObject({ kind: "binary", op: "+" });
  });

  test("errors come back with a position and never throw", () => {
    const r = parseCalc("SUM([a]\n + )");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ line: 2, column: 4 });
    for (const bad of [
      "[a",
      "'open",
      "#2024",
      "/* x",
      "{FIXED [a] SUM([b])}",
      "IF [a] THEN 1",
      "$",
    ]) {
      expect(parseCalc(bad).ok).toBe(false);
    }
  });

  test("every formula in the sample parses, except the one meant to fail", async () => {
    const dir = join(import.meta.dir, "../../../../fixtures/tableau/synthetic/model");
    const formulas: string[] = [];
    for (const file of ["Sales.tds", "Sales Dashboard.twb"]) {
      const root = parseXml(await Bun.file(join(dir, file)).text());
      for (const c of descendants(root, "calculation")) {
        if (c.attrs["formula"] !== undefined) formulas.push(c.attrs["formula"]);
      }
    }
    const failed = formulas.filter((f) => !parseCalc(f).ok);
    expect(formulas.length).toBeGreaterThan(10);
    expect(failed).toEqual(["SUM([sales]"]);
  });
});
