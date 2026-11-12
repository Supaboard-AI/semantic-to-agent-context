import { expect, test } from "bun:test";
import { join } from "node:path";
import { annotation, childOf, childrenOf, flag, parseTmdl, prop, splitColumnRef } from "./tmdl.ts";

const DEF = join(
  import.meta.dir,
  "../../../fixtures/power-bi/sales-pbip/model/Sales.SemanticModel/definition",
);

test("objects, properties, flags, descriptions and annotations", () => {
  const [table] = parseTmdl(
    [
      "/// Sales table",
      "table Sales",
      "\tlineageTag: abc",
      "",
      "\t/// Units sold",
      "\tmeasure 'Sales Qty' = sum('Sales'[Quantity])",
      "\t\tformatString: #,##0",
      '\t\tdisplayFolder: "Base, ""core"""',
      "",
      "\tcolumn Quantity",
      "\t\tdataType: int64",
      "\t\tisHidden",
      "",
      '\t\tannotation PBI_FormatHint = {"isCustom":true}',
      "",
      "\t\tchangedProperty = IsHidden",
    ].join("\n"),
  );
  expect(table?.type).toBe("table");
  expect(table?.name).toBe("Sales");
  expect(table?.description).toBe("Sales table");
  expect(table && prop(table, "lineageTag")).toBe("abc");
  const measure = table && childOf(table, "measure");
  expect(measure?.name).toBe("Sales Qty");
  expect(measure?.value).toBe("sum('Sales'[Quantity])");
  expect(measure?.description).toBe("Units sold");
  expect(measure && prop(measure, "displayFolder")).toBe('Base, "core"');
  const column = table && childOf(table, "column");
  expect(column && flag(column, "isHidden")).toBe(true);
  expect(column && flag(column, "isKey")).toBe(false);
  expect(column && annotation(column, "PBI_FormatHint")).toBe('{"isCustom":true}');
  expect(column && prop(column, "changedProperty")).toBe("IsHidden");
});

test("multi-line and backtick expressions are dedented; properties after them still attach", () => {
  const [table] = parseTmdl(
    [
      "table T",
      "\tmeasure 'A' =",
      "\t\t\t",
      "\t\t\tVAR x = 1",
      "\t\t\tRETURN",
      "\t\t\t    x",
      "\t\tformatString: 0",
      "",
      "\tmeasure B = ```",
      "\t\t\tSUM ( T[C] )",
      "",
      "\t\t\t```",
      "\t\tlineageTag: b",
      "\tpartition T-1 = m",
      "\t\tmode: import",
      "\t\tsource =",
      "\t\t\t\tlet",
      "\t\t\t\t    S = 1",
      "\t\t\t\tin",
      "\t\t\t\t    S",
      "",
      "\tannotation PBI_Id = 1",
    ].join("\n"),
  );
  const [a, b] = table ? childrenOf(table, "measure") : [];
  expect(a?.value).toBe("VAR x = 1\nRETURN\n    x");
  expect(a && prop(a, "formatString")).toBe("0");
  expect(b?.value).toBe("SUM ( T[C] )");
  expect(b && prop(b, "lineageTag")).toBe("b");
  const partition = table && childOf(table, "partition");
  expect(partition?.name).toBe("T-1");
  expect(partition?.value).toBe("m");
  expect(partition && prop(partition, "source")).toBe("let\n    S = 1\nin\n    S");
  expect(table && annotation(table, "PBI_Id")).toBe("1");
});

test("quoted names with escapes and column references", () => {
  const [role] = parseTmdl(
    "role 'Bob''s role'\n\ttablePermission Store = 'Store'[Code] IN {\"1\"}\n",
  );
  expect(role?.name).toBe("Bob's role");
  expect(role?.children[0]).toMatchObject({ type: "tablePermission", name: "Store" });
  expect(splitColumnRef("Sales.'Order Date'")).toEqual({ table: "Sales", column: "Order Date" });
  expect(splitColumnRef("'My ''T'''.Col")).toEqual({ table: "My 'T'", column: "Col" });
});

test("every fixture file parses into typed objects", async () => {
  const glob = new Bun.Glob("**/*.tmdl");
  for await (const file of glob.scan(DEF)) {
    const nodes = parseTmdl(await Bun.file(join(DEF, file)).text());
    expect(nodes.length).toBeGreaterThan(0);
    for (const n of nodes) expect(n.type).toMatch(/^[a-zA-Z]+$/);
  }
  const sales = parseTmdl(await Bun.file(join(DEF, "tables/Sales.tmdl")).text())[0];
  expect(sales && childrenOf(sales, "measure").length).toBe(19);
  const margin = sales && childrenOf(sales, "measure").find((m) => m.name === "Margin");
  const kpi = margin && childOf(margin, "kpi");
  expect(kpi && prop(kpi, "targetExpression")).toBe("[Margin % Overall]");
  expect(kpi && prop(kpi, "statusExpression")).toStartWith("VAR MarginPercentage");
  const ti = parseTmdl(await Bun.file(join(DEF, "tables/Time Intelligence.tmdl")).text())[0];
  const group = ti && childOf(ti, "calculationGroup");
  const items = group ? childrenOf(group, "calculationItem") : [];
  expect(items.map((i) => i.name)).toEqual(["YTD", "QTD", "MTD", "PY", "YOY%", "YOY", "Current"]);
  expect(items[4] && prop(items[4], "formatStringDefinition")).toBe('"#,##0.00%"');
});
