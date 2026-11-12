import { describe, expect, test } from "bun:test";
import { posix } from "node:path";
import { metabaseSampleModel, salesModel } from "@s2ac/core/testing";
import { GOLDEN_CASES, GOLDEN_DIR, readTree, renderCase, renderModels } from "../test/golden.ts";
import { BudgetError, checkBudgets } from "./budget.ts";
import { pickExamples } from "./examples.ts";
import { cell, compactJson, fence } from "./md.ts";
import { PROFILES } from "./profiles.ts";

describe("golden output", () => {
  for (const name of Object.keys(GOLDEN_CASES)) {
    test(name, async () => {
      const expected = await readTree(posix.join(GOLDEN_DIR, name));
      const actual = renderCase(name);
      expect([...actual.keys()]).toEqual([...expected.keys()]);
      for (const [path, text] of actual)
        expect(`${path}\n${text}`).toBe(`${path}\n${expected.get(path)}`);
    });
  }
});

test("input order doesn't change the output", () => {
  const shuffle = <T>(items: T[]) => [...items].reverse();
  const a = metabaseSampleModel();
  const b = metabaseSampleModel();
  b.datasets = shuffle(b.datasets);
  b.metrics = shuffle(b.metrics);
  b.relationships = shuffle(b.relationships);
  b.verified_queries = shuffle(b.verified_queries);
  expect(renderModels([b, salesModel()])).toEqual(renderModels([salesModel(), a]));
});

/** The sample split in two domains: orders and products, and the rest. */
function splitSample() {
  const model = metabaseSampleModel();
  const shop = new Set(["orders", "products"]);
  return {
    ...model,
    datasets: model.datasets.map((d) => ({ ...d, domain: shop.has(d.id) ? "Shop" : "Customers" })),
  };
}

function brokenLinks(files: Map<string, string>): string[] {
  const broken: string[] = [];
  for (const [path, text] of files) {
    if (!path.endsWith(".md")) continue;
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (target === undefined || /^[a-z]+:/.test(target)) continue;
      const [file = "", anchorId] = target.split("#");
      const resolved = file === "" ? path : posix.normalize(posix.join(posix.dirname(path), file));
      const body = files.get(resolved);
      if (body === undefined) broken.push(`${path}: ${target} (no file)`);
      else if (anchorId !== undefined && !body.includes(`<a id="${anchorId}"></a>`)) {
        broken.push(`${path}: ${target} (no anchor)`);
      }
    }
  }
  return broken;
}

test("every relative link points at a rendered file and anchor", () => {
  expect(brokenLinks(renderModels([metabaseSampleModel(), salesModel()]))).toEqual([]);
  expect(brokenLinks(renderModels([splitSample(), salesModel()]))).toEqual([]);
});

test("a model whose datasets carry a domain gets one domain file per domain", () => {
  const files = renderModels([splitSample()]);
  expect([...files.keys()].filter((p) => p.startsWith("domains/"))).toEqual([
    "domains/sample/customers.md",
    // The native metric has no dataset and no domain, so it falls back to one named after the model.
    "domains/sample/sample_database.md",
    "domains/sample/shop.md",
  ]);
  const shop = files.get("domains/sample/shop.md") ?? "";
  expect(shop).toContain("# Domain: Shop (`sample/shop`)");
  // Metrics follow their dataset: every sample metric is defined on orders, except the native one.
  expect(shop).toContain("[Revenue](../../metrics/sample/revenue.md)");
  expect(files.get("domains/sample/customers.md")).not.toContain("metrics/sample/revenue.md");
  expect(files.get("INDEX.md")).toContain("- [Customers](domains/sample/customers.md): ");
  expect(files.get("metrics/sample/revenue.md")).toContain(
    "- Domain: [Shop](../../domains/sample/shop.md)",
  );
});

test("hidden fields appear only when something references them", () => {
  const files = renderModels([metabaseSampleModel(), salesModel()]);
  expect(files.get("entities/sample/products.md")).not.toContain("`ean`");
  // A join uses sales.customer_key, so the agent needs it.
  expect(files.get("entities/sales/sales.md")).toContain("`customer_key` (CustomerKey)");
});

test("an opaque metric says what to do instead and prints its SQL once", () => {
  const text = renderModels([metabaseSampleModel()]).get("metrics/sample/repeat_customer_rate.md");
  expect(text).toContain("No IR ([opaque](../../ir-spec.md#opaque))");
  expect(text?.split("COUNT(CASE WHEN n > 1").length).toBe(2);
});

test("budgets fail the build and list every file over, not only the first", () => {
  const files = [
    { path: "metrics/a/x.md", kind: "metric" as const, bytes: 2000 },
    { path: "metrics/a/y.md", kind: "metric" as const, bytes: 1000 },
    { path: "metrics/a/z.md", kind: "metric" as const, bytes: 1600 },
    { path: "ir-spec.md", kind: "ir_spec" as const, bytes: 10_000_000 },
  ];
  checkBudgets(files, PROFILES.default);
  try {
    checkBudgets(files, {
      ...PROFILES.default,
      budgets: { ...PROFILES.default.budgets, metric: 1536 },
    });
    throw new Error("expected a BudgetError");
  } catch (error) {
    expect(error).toBeInstanceOf(BudgetError);
    expect((error as BudgetError).over.map((f) => f.path)).toEqual([
      "metrics/a/x.md",
      "metrics/a/z.md",
    ]);
  }
});

test("the same tables and metrics in two sources are listed as shared and agreeing", () => {
  const copy = { ...metabaseSampleModel(), id: "sample_copy" };
  const index = renderModels([metabaseSampleModel(), copy]).get("INDEX.md") ?? "";
  expect(index).toContain(
    "- `h2:.public.orders`: [orders](entities/sample/orders.md) (`sample`), [orders](entities/sample_copy/orders.md) (`sample_copy`)",
  );
  expect(index).toContain(
    '- "revenue": [Revenue](metrics/sample/revenue.md) (Metabase `sample`), [Revenue](metrics/sample_copy/revenue.md) (Metabase `sample_copy`): **agree**',
  );
  // The SQL-only metric has no IR, so it can't be compared.
  expect(index).toContain(
    '- "repeat customer rate": [Repeat customer rate](metrics/sample/repeat_customer_rate.md) (Metabase `sample`), [Repeat customer rate](metrics/sample_copy/repeat_customer_rate.md) (Metabase `sample_copy`): **can\'t be compared**',
  );
});

test("examples put tricky metrics first and keep at most three per domain", () => {
  const model = metabaseSampleModel();
  model.verified_queries.push(
    {
      id: "a_plain",
      question: "Order count",
      metrics: ["order_count"],
      dimensions: [],
      source: "test",
    },
    {
      id: "z_widgets",
      question: "Widget revenue by month",
      metrics: ["widget_revenue"],
      dimensions: [],
      source: "test",
    },
  );
  expect(pickExamples(model).map((q) => q.id)).toEqual([
    "z_widgets",
    "a_plain",
    "orders_by_customer_source",
  ]);
  const files = renderModels([model]);
  expect(files.get("metrics/sample/widget_revenue.md")).toContain(
    "- Examples: [Widget revenue by month](../../examples/sample/z_widgets.md)",
  );
  expect(files.get("examples/sample/z_widgets.md")).toContain("# Example: Widget revenue by month");
  expect(files.get("domains/sample.md")).not.toContain("revenue_by_product_category");
});

test("glossary terms from the source get their own section above the synonyms", () => {
  const model = {
    ...metabaseSampleModel(),
    glossary: [
      { term: "AOV", definition: "Average order value.", synonyms: ["basket size"] },
      { term: "Churn", definition: "A customer with no order in 90 days.", synonyms: [] },
    ],
  };
  const text = renderModels([model]).get("glossary.md") ?? "";
  expect(text).toContain("## Business terms\n\n| Term | Definition |");
  expect(text.indexOf("| AOV | Average order value. |")).toBeLessThan(text.indexOf("| Churn |"));
  expect(text).toContain('| basket size | term "AOV" |');
  expect(text.indexOf("## Business terms")).toBeLessThan(text.indexOf("## Synonyms"));
});

test("the domain file lists calculation groups and parameters", () => {
  const text = renderModels([salesModel()]).get("domains/sales.md") ?? "";
  expect(text).toContain("## Calculation groups");
  expect(text).toContain(
    "- `time_intelligence` Time Intelligence (pick an item with [Time Intelligence]",
  );
  expect(text).toContain("  - `ytd` YTD: ");
  expect(text).toContain("## Parameters");
  expect(text).toContain(
    "- `metric_choice` Metric: switches the shown value between [Sales Amount]",
  );
  const manifest = JSON.parse(renderModels([salesModel()]).get("manifest.json") ?? "{}");
  expect(JSON.stringify(manifest.coverage)).not.toContain("context.not_rendered");
});

test("markdown helpers escape cells, lengthen fences and print IR with op first", () => {
  expect(cell("a|b\n  c\\d")).toBe("a\\|b c\\\\d");
  expect(fence("sql", "x ``` y")).toBe("````sql\nx ``` y\n````");
  expect(compactJson({ value: 1, op: "literal", args: [{ b: 1, a: 2 }] })).toBe(
    '{"op":"literal","args":[{"a":2,"b":1}],"value":1}',
  );
});
