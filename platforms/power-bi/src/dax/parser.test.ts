import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseTmdl, type TmdlNode } from "../tmdl.ts";
import type { DaxExpr } from "./ast.ts";
import { DAX_FUNCTIONS } from "./keywords.ts";
import { parseDax, parseDaxQuery } from "./parser.ts";

/** A compact s-expression, so tests read like the DAX they check. */
function show(e: DaxExpr | null): string {
  if (e === null) return "_";
  switch (e.kind) {
    case "number":
      return e.text;
    case "string":
      return JSON.stringify(e.value);
    case "boolean":
      return e.value ? "TRUE" : "FALSE";
    case "date":
      return `dt${JSON.stringify(e.value)}`;
    case "table":
      return `'${e.name}'`;
    case "name":
      return e.name;
    case "column":
      return e.table === undefined ? `[${e.name}]` : `'${e.table}'[${e.name}]`;
    case "call":
      return `${e.name}(${e.args.map(show).join(", ")})`;
    case "binary":
      return `(${show(e.left)} ${e.op} ${show(e.right)})`;
    case "unary":
      return `(${e.op} ${show(e.arg)})`;
    case "var":
      return `(VAR ${e.vars.map((v) => `${v.name}=${show(v.expr)}`).join(" ")} RETURN ${show(e.body)})`;
    case "table_constructor":
      return `{${e.rows.map((r) => (r.length === 1 ? show(r[0] ?? null) : `(${r.map(show).join(", ")})`)).join(", ")}}`;
    case "tuple":
      return `(${e.items.map(show).join(", ")})`;
  }
}

function p(text: string): string {
  const r = parseDax(text);
  if (!r.ok) throw new Error(`${r.error.message} at ${r.error.line}:${r.error.column}`);
  return show(r.value);
}

describe("literals and references", () => {
  test("literals", () => {
    expect(p("42")).toBe("42");
    expect(p("1.5e3")).toBe("1.5e3");
    expect(p(".5")).toBe(".5");
    expect(p('"say ""hi"""')).toBe('"say \\"hi\\""');
    expect(p("TRUE")).toBe("TRUE");
    expect(p("false")).toBe("FALSE");
    expect(p("TRUE()")).toBe("TRUE()");
    expect(p('dt"2024-01-31"')).toBe('dt"2024-01-31"');
    expect(p("BLANK()")).toBe("BLANK()");
  });

  test("every reference form, with escaping", () => {
    expect(p("'Sales'[Quantity]")).toBe("'Sales'[Quantity]");
    expect(p("Sales[Quantity]")).toBe("'Sales'[Quantity]");
    expect(p("[Sales Amount]")).toBe("[Sales Amount]");
    expect(p("'Bob''s'[A]]B]")).toBe("'Bob's'[A]B]");
    expect(p("'Sales'")).toBe("'Sales'");
    expect(p("Sales")).toBe("Sales");
    expect(p("'Parameter - Measure'[Parameter - Measure Fields]")).toBe(
      "'Parameter - Measure'[Parameter - Measure Fields]",
    );
  });

  test("keywords and function names are case-insensitive", () => {
    expect(p("sum('Sales'[Quantity])")).toBe("SUM('Sales'[Quantity])");
    expect(p("var x = 1 return x")).toBe("(VAR x=1 RETURN x)");
    expect(p("NOT isblank([M])")).toBe("(NOT ISBLANK([M]))");
  });

  test("comments", () => {
    expect(p("1 // one\n+ 2 -- two\n + /* three */ 3")).toBe("((1 + 2) + 3)");
  });
});

describe("operators and precedence", () => {
  test("arithmetic", () => {
    expect(p("1 + 2 * 3")).toBe("(1 + (2 * 3))");
    expect(p("(1 + 2) * 3")).toBe("((1 + 2) * 3)");
    expect(p("1 - 2 - 3")).toBe("((1 - 2) - 3)");
    expect(p("8 / 4 / 2")).toBe("((8 / 4) / 2)");
    expect(p("-2 ^ 2")).toBe("(- (2 ^ 2))");
    expect(p("2 * -3")).toBe("(2 * (- 3))");
    expect(p("+[A]")).toBe("(+ [A])");
  });

  test("concatenation sits between arithmetic and comparison", () => {
    expect(p('"a" & 1 + 2 = "a3"')).toBe('(("a" & (1 + 2)) = "a3")');
  });

  test("comparisons, logic and NOT", () => {
    expect(p("[A] > 1 && [B] <= 2 || [C] <> 3")).toBe("((([A] > 1) && ([B] <= 2)) || ([C] <> 3))");
    expect(p("[A] == BLANK()")).toBe("([A] == BLANK())");
    expect(p("NOT [A] = 1 && [B]")).toBe("((NOT ([A] = 1)) && [B])");
    expect(p("NOT ( [A] )")).toBe("(NOT [A])");
    expect(p("[A] >= 1")).toBe("([A] >= 1)");
  });

  test("IN with lists and tuples", () => {
    expect(p('\'Store\'[Store Code] IN {"1","2","4"}')).toBe(
      '(\'Store\'[Store Code] IN {"1", "2", "4"})',
    );
    expect(p("( T[A], T[B] ) in { (1, 2), (3, 4) }")).toBe(
      "(('T'[A], 'T'[B]) IN {(1, 2), (3, 4)})",
    );
    expect(p("NOT T[A] IN {1}")).toBe("(NOT ('T'[A] IN {1}))");
  });
});

describe("VAR / RETURN, constructors and arguments", () => {
  test("VAR blocks, nested", () => {
    expect(p("VAR a = 1 VAR b = a + 1 RETURN a * b")).toBe("(VAR a=1 b=(a + 1) RETURN (a * b))");
    expect(p("VAR a = VAR inner = 2 RETURN inner * 2 RETURN a")).toBe(
      "(VAR a=(VAR inner=2 RETURN (inner * 2)) RETURN a)",
    );
    expect(p("IF(x, VAR y = 1 RETURN y)")).toBe("IF(x, (VAR y=1 RETURN y))");
  });

  test("table constructors and row tuples", () => {
    expect(p("{}")).toBe("{}");
    expect(p("{1}")).toBe("{1}");
    expect(p('{ ("a", 1), ("b", 2) }')).toBe('{("a", 1), ("b", 2)}');
  });

  test("empty and optional arguments", () => {
    expect(p("RANKX(ALL(T), [M], , DESC)")).toBe("RANKX(ALL(T), [M], _, DESC)");
    expect(p("REMOVEFILTERS()")).toBe("REMOVEFILTERS()");
    expect(p("f(,)")).toBe("F(_, _)");
  });

  test("dotted function names", () => {
    expect(p("PERCENTILEX.INC(T, T[A], 0.9)")).toBe("PERCENTILEX.INC(T, 'T'[A], 0.9)");
    expect(p("STDEV.S(T[A])")).toBe("STDEV.S('T'[A])");
  });
});

describe("function families", () => {
  const cases: Array<[string, string]> = [
    // Aggregation and iterators
    ["SUMX(Sales, Sales[Q] * Sales[P])", "SUMX(Sales, ('Sales'[Q] * 'Sales'[P]))"],
    ["AVERAGEX(VALUES('Calendar'[Date]), [M])", "AVERAGEX(VALUES('Calendar'[Date]), [M])"],
    ["DISTINCTCOUNTNOBLANK(T[C])", "DISTINCTCOUNTNOBLANK('T'[C])"],
    // Filter modifiers
    ["CALCULATE([M], KEEPFILTERS(T[C] = 1))", "CALCULATE([M], KEEPFILTERS(('T'[C] = 1)))"],
    ["CALCULATE([M], ALLEXCEPT(T, T[C]))", "CALCULATE([M], ALLEXCEPT(T, 'T'[C]))"],
    ["CALCULATE([M], ALLSELECTED())", "CALCULATE([M], ALLSELECTED())"],
    [
      "CALCULATE([M], USERELATIONSHIP(A[x], B[y]))",
      "CALCULATE([M], USERELATIONSHIP('A'[x], 'B'[y]))",
    ],
    [
      "CALCULATE([M], CROSSFILTER(A[x], B[y], BOTH))",
      "CALCULATE([M], CROSSFILTER('A'[x], 'B'[y], BOTH))",
    ],
    ["CALCULATE([M], TREATAS({1}, T[C]))", "CALCULATE([M], TREATAS({1}, 'T'[C]))"],
    // Time intelligence
    ["TOTALYTD([M], 'Calendar'[Date], \"06-30\")", "TOTALYTD([M], 'Calendar'[Date], \"06-30\")"],
    [
      "DATESINPERIOD(C[D], MAX(C[D]), -12, MONTH)",
      "DATESINPERIOD('C'[D], MAX('C'[D]), (- 12), MONTH)",
    ],
    ["DATEADD(C[D], -1, YEAR)", "DATEADD('C'[D], (- 1), YEAR)"],
    // Table
    ['SUMMARIZECOLUMNS(T[A], "n", [M])', "SUMMARIZECOLUMNS('T'[A], \"n\", [M])"],
    ["TOPN(5, T, [M], DESC)", "TOPN(5, T, [M], DESC)"],
    ["FILTER(ALL(T), [M] > 0)", "FILTER(ALL(T), ([M] > 0))"],
    ['DATATABLE("A", STRING, {{"x"}})', 'DATATABLE("A", STRING, {{"x"}})'],
    // Logical
    ['SWITCH(TRUE(), [A] > 1, "x", "y")', 'SWITCH(TRUE(), ([A] > 1), "x", "y")'],
    ["IFERROR(1/0, BLANK())", "IFERROR((1 / 0), BLANK())"],
    ["COALESCE([A], 0)", "COALESCE([A], 0)"],
    // Text
    ['FORMAT([M], "0.0%")', 'FORMAT([M], "0.0%")'],
    ['CONCATENATEX(T, T[A], ", ")', "CONCATENATEX(T, 'T'[A], \", \")"],
    // Math
    ["ROUND(DIVIDE([A], [B]), 2)", "ROUND(DIVIDE([A], [B]), 2)"],
    // Information
    ["ISINSCOPE(T[A])", "ISINSCOPE('T'[A])"],
    ["USERPRINCIPALNAME()", "USERPRINCIPALNAME()"],
    // Calculation groups
    ["SELECTEDMEASURE()", "SELECTEDMEASURE()"],
    ["SELECTEDMEASUREFORMATSTRING()", "SELECTEDMEASUREFORMATSTRING()"],
    // Window
    [
      "OFFSET(-1, ALLSELECTED(T[A]), ORDERBY(T[A], ASC))",
      "OFFSET((- 1), ALLSELECTED('T'[A]), ORDERBY('T'[A], ASC))",
    ],
    ["WINDOW(1, ABS, 0, REL, T)", "WINDOW(1, ABS, 0, REL, T)"],
  ];
  for (const [dax, expected] of cases) test(dax, () => expect(p(dax)).toBe(expected));

  test("the keyword list is the ported one", () => {
    expect(DAX_FUNCTIONS.has("SAMEPERIODLASTYEAR")).toBe(true);
    expect(DAX_FUNCTIONS.has("CHISQ.DIST.RT")).toBe(true);
    expect(DAX_FUNCTIONS.size).toBeGreaterThan(300);
  });
});

describe("queries", () => {
  test("DEFINE, EVALUATE, ORDER BY, START AT", () => {
    const r = parseDaxQuery(
      [
        "DEFINE",
        "  MEASURE Sales[Total] = SUM(Sales[Q])",
        "  VAR _top = 5",
        "  TABLE T2 = {1, 2}",
        "  COLUMN 'Sales'[Twice] = Sales[Q] * 2",
        "EVALUATE TOPN(_top, VALUES(Product[Name]), [Total])",
        "ORDER BY [Total] DESC, Product[Name]",
        "START AT 100",
        "EVALUATE { 1 }",
      ].join("\n"),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.define.map((d) => [d.kind, d.name])).toEqual([
      ["measure", "Total"],
      ["var", "_top"],
      ["table", "T2"],
      ["column", "Twice"],
    ]);
    expect(r.value.evaluate).toHaveLength(2);
    expect(r.value.evaluate[0]?.orderBy.map((o) => [show(o.expr), o.direction])).toEqual([
      ["[Total]", "desc"],
      ["'Product'[Name]", "asc"],
    ]);
    expect(r.value.evaluate[0]?.startAt.map(show)).toEqual(["100"]);
  });
});

describe("error tolerance", () => {
  const bad: Array<[string, number, number]> = [
    ["SUM(", 1, 5],
    ["1 +", 1, 4],
    ["'unclosed", 1, 1],
    ["[unclosed", 1, 1],
    ['"unclosed', 1, 1],
    ["1 2", 1, 3],
    ["VAR x = 1", 1, 10],
    ["CALCULATE([M],\n  ALL(T)\n  )) ", 3, 4],
    ["@", 1, 1],
    ["/* never closed", 1, 1],
    ["RETURN 1", 1, 1],
    ["", 1, 1],
  ];
  for (const [text, line, column] of bad) {
    test(JSON.stringify(text), () => {
      const r = parseDax(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect([r.error.line, r.error.column]).toEqual([line, column]);
    });
  }

  test("deep nesting is an error, not a crash", () => {
    const r = parseDax(`${"(".repeat(100_000)}1${")".repeat(100_000)}`);
    expect(r.ok).toBe(false);
  });
});

// ── Regression: every DAX expression in the sample models parses ─────────────────────────────

const FIXTURES = join(import.meta.dir, "../../../../fixtures/power-bi");
/** Object types whose `= value` is DAX. */
const DAX_OBJECTS = new Set(["measure", "column", "calculationItem", "tablePermission"]);
const DAX_PROPERTIES = new Set([
  "targetExpression",
  "statusExpression",
  "trendExpression",
  "formatStringDefinition",
  "detailRowsDefinition",
]);

function daxIn(nodes: TmdlNode[], file: string, out: Array<[string, string]>, calculated = false) {
  for (const n of nodes) {
    if (n.value !== undefined && DAX_OBJECTS.has(n.type) && n.name !== undefined) {
      out.push([`${file}#${n.type}:${n.name}`, n.value]);
    }
    if (n.value !== undefined && DAX_PROPERTIES.has(n.type))
      out.push([`${file}#${n.type}`, n.value]);
    const isCalculated = n.type === "partition" && n.value === "calculated";
    if (calculated && n.type === "source" && n.value !== undefined) {
      out.push([`${file}#calculated`, n.value]);
    }
    daxIn(n.children, file, out, isCalculated);
  }
}

test("every measure, column, calculation item, RLS filter and calculated table parses", async () => {
  const found: Array<[string, string]> = [];
  for await (const file of new Bun.Glob("**/definition/**/*.tmdl").scan(FIXTURES)) {
    daxIn(parseTmdl(await Bun.file(join(FIXTURES, file)).text()), file, found);
  }
  const failures = found.flatMap(([where, dax]) => {
    const r = parseDax(dax);
    return r.ok ? [] : [`${where}: ${r.error.message} at ${r.error.line}:${r.error.column}`];
  });
  expect(failures).toEqual([]);
  // Measures, KPI expressions, RLS filters, calculated tables and calculation items.
  expect(found.length).toBeGreaterThan(50);
});
