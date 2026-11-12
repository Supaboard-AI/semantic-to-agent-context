import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { coverageReport } from "../driver.ts";
import { IR_VERSION, type MetricExpr, type Predicate, type RowExpr } from "../ir.ts";
import { buildContext } from "../pipeline.ts";
import { metric, salesModel } from "../testing/index.ts";
import { validateModel } from "../validate.ts";
import {
  ALL_SPEC_KEYS,
  IR_SPEC_SECTIONS,
  IR_SPEC_VERSION,
  irSpecUsage,
  parseSpec,
  renderIrSpec,
  selectSections,
} from "./spec.ts";

describe("spec coverage (no drift between the IR and the spec)", () => {
  test("every IR construct is covered by exactly one section", () => {
    const owners = new Map<string, string[]>();
    for (const s of IR_SPEC_SECTIONS) {
      if (s.covers === "always") continue;
      for (const key of s.covers) owners.set(key, [...(owners.get(key) ?? []), s.id]);
    }
    const problems = ALL_SPEC_KEYS.filter((k) => owners.get(k)?.length !== 1).map(
      (k) => `${k}: ${owners.get(k)?.join(", ") ?? "no section"}`,
    );
    expect(problems).toEqual([]);
  });

  test("section IDs are unique", () => {
    const ids = IR_SPEC_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("unknown keys in the source are rejected", () => {
    expect(() => parseSpec('<!-- section id="x" covers="op:frobnicate" -->\n## X\n')).toThrow(
      "unknown key op:frobnicate",
    );
    expect(() => parseSpec('<!-- section id="x" covers="always" -->\nno heading\n')).toThrow(
      "no ## heading",
    );
  });

  test("every example is valid IR against the Sales model", () => {
    const examples = IR_SPEC_SECTIONS.flatMap((s) =>
      [...s.body.matchAll(/```json ir:([a-z-]+)\n(.*?)\n```/gs)].map((m) => ({
        section: s.id,
        level: m[1] as string,
        ir: JSON.parse(m[2] as string),
      })),
    );
    expect(examples.length).toBeGreaterThanOrEqual(24);

    const model = salesModel();
    model.parameters.push({
      id: "discount",
      name: "Discount",
      kind: "value",
      datatype: "decimal",
      allowed_values: [],
      choices: [],
    });
    const wrap = (level: string, ir: unknown): MetricExpr => {
      switch (level) {
        case "metric":
        case "calc-item":
          return ir as MetricExpr;
        case "row":
          return { op: "aggregate", agg: "sum", dataset: "sales", expr: ir as RowExpr };
        case "predicate":
          return {
            op: "in_context",
            modifiers: [{ op: "set_filter", predicate: ir as Predicate, mode: "intersect" }],
            of: { op: "metric", metric: "sales_qty" },
          };
        default:
          throw new Error(`unknown example level ${level}`);
      }
    };
    examples.forEach((e, i) => {
      if (e.level === "calc-item") {
        model.calculation_groups[0]?.items.push({
          id: `example_${i}`,
          name: e.section,
          expressions: [],
          ir: e.ir,
        });
      } else {
        model.metrics.push(metric(`example_${i}`, e.section, wrap(e.level, e.ir)));
      }
    });
    expect(validateModel(model).map((issue) => `${issue.path}: ${issue.message}`)).toEqual([]);
  });
});

describe("selection and rendering", () => {
  const salesContext = () => {
    const m = salesModel();
    return buildContext([{ model: m, report: coverageReport(m, []) }]).context;
  };

  test("a build gets only the sections it uses", () => {
    const usage = irSpecUsage(salesContext());
    expect(selectSections(usage).map((s) => s.id)).toEqual([
      "reading",
      "fields",
      "null-semantics",
      "aggregate",
      "field",
      "literal",
      "arithmetic",
      "divide",
      "function",
      "if",
      "metric",
      "selected-metric",
      "in-context",
      "remove-filters",
      "set-filter",
      "use-relationship",
      "time",
      "time-to-date",
      "time-shift",
      "iterate",
      "comparisons",
      "value-conditions",
      "opaque",
    ]);
    const text = renderIrSpec(usage);
    // tables keep only used rows
    expect(text).toContain("| `count_distinct` |");
    expect(text).not.toContain("| `median` |");
    expect(text).toContain("| `round` |");
    expect(text).not.toContain("| `sqrt` |");
    expect(text).not.toContain("## `at_grain`");
  });

  test("an empty build still explains how to read the IR", () => {
    expect(selectSections(new Set()).map((s) => s.id)).toEqual(["reading", "fields"]);
  });

  test("output is clean, versioned and deterministic", () => {
    const all = renderIrSpec("all");
    expect(
      all.startsWith(`# IR spec\n\nVersion ${IR_SPEC_VERSION} (metric IR version ${IR_VERSION}).`),
    ).toBe(true);
    expect(all).not.toContain("{{");
    expect(all).not.toContain("ir:metric");
    expect(all).not.toContain("<!--");
    expect(all.endsWith("\n")).toBe(true);
    expect(renderIrSpec("all")).toBe(all);
    for (const s of IR_SPEC_SECTIONS) expect(all).toContain(`<a id="${s.id}"></a>`);
  });

  test("the published reference is up to date (bun run gen:ir-spec)", async () => {
    const file = join(import.meta.dir, "../../../docs/reference/ir-spec.md");
    expect(await Bun.file(file).text()).toBe(renderIrSpec("all"));
  });
});
