import { expect, test } from "bun:test";
import { join } from "node:path";
import { type SemanticModel, VISUAL_TYPES, type Visual } from "@s2ac/core";
import { column, dataset, ir, metric, model } from "@s2ac/core/testing";
import { golden } from "@s2ac/platforms-shared/testing";
import { buildFor, renderDashboardPrompts, toGrid } from "./dashboards.ts";

const FIXTURE = join(
  import.meta.dir,
  "../../../fixtures/metabase/docker-sample/normalized.golden.json",
);

test("the real Metabase capture's dashboards become one prompt per report (golden)", async () => {
  const g = await Bun.file(FIXTURE).json();
  const out = renderDashboardPrompts({ ...g.model, presentation: g.presentation }, g.coverage);
  expect([...out.keys()]).toEqual([
    "dashboards/sample/e_commerce_insights.prompt.md",
    "dashboards/sample/sales_overview.prompt.md",
  ]);
  for (const [path, text] of out) {
    expect(text).toBe(await golden(join(import.meta.dir, "../test/docker-sample", path), text));
  }
  const sales = out.get("dashboards/sample/sales_overview.prompt.md") ?? "";
  expect(sales).toContain('one Supaboard dashboard with 2 page(s) (tabs): "Overview", "Orders"');
  expect(sales).toContain('- Shows: `revenue_2` "Revenue"\n- By: Category (Products)');
  expect(sales).toContain("## Manual steps");
  // Every visual is either built or listed as a manual step.
  const visuals = (g.presentation.reports as Array<{ pages: Array<{ visuals: unknown[] }> }>)
    .flatMap((r) => r.pages)
    .reduce((n, p) => n + p.visuals.length, 0);
  const all = [...out.values()].join("\n");
  const built = all.match(/^### \d+\. /gm)?.length ?? 0;
  const manual = all.match(/^- Page "/gm)?.length ?? 0;
  expect(built + manual).toBe(visuals);
});

test("layouts scale to the 48-column grid and stay on it", () => {
  const box = (x: number, width: number) => ({ x, y: 2, width, height: 3 });
  expect(toGrid(box(6, 12), 24)).toEqual({ x: 12, y: 4, w: 24, h: 6 });
  expect(toGrid(box(640, 640), 1280)).toEqual({ x: 24, y: 0, w: 24, h: 1 });
  expect(toGrid(box(20, 30), 24)).toEqual({ x: 0, y: 4, w: 48, h: 6 });
});

test("every visual type has a way to be built", () => {
  for (const type of VISUAL_TYPES) expect(buildFor(type).kind).toBeDefined();
  expect(buildFor("matrix")).toEqual({ kind: "table", pivot: true });
  expect(buildFor("kpi")).toEqual({ kind: "kpi" });
  expect(buildFor("treemap")).toEqual({ kind: "chart", chart: "treemap" });
  expect(buildFor("other")).toEqual({ kind: "manual" });
});

function mongoModel(): SemanticModel {
  const visual: Visual = {
    id: "events",
    type: "line",
    source_type: "line",
    title: "Events",
    measures: [{ metric: "events" }],
    dimensions: ["events.day"],
    filters: [ir.eq("events.kind", "click")],
    sort: [{ by: { metric: "events" }, direction: "desc" }],
    top_n: { n: 5, by: { metric: "events" } },
    layout: { x: 0, y: 0, width: 12, height: 4 },
  };
  return model("app", "metabase", {
    datasources: [{ id: "mongo", name: "Mongo", kind: "mongodb", mode: "direct" }],
    datasets: [
      dataset(
        "events",
        "Events",
        [column("day", "Day", "date"), column("kind", "Kind", "string")],
        {
          binding: { status: "bound", datasource: "mongo" },
        },
      ),
    ],
    metrics: [metric("events", "Events", ir.countRows("events"), { dataset: "events" })],
    presentation: {
      reports: [
        {
          id: "usage",
          name: "Usage",
          filters: [],
          pages: [
            {
              id: "main",
              name: "Main",
              ordinal: 0,
              filters: [],
              slicers: [{ id: "kind", title: "Kind", field: "events.kind", mode: "multi" }],
              visuals: [visual],
              hidden: false,
            },
          ],
        },
      ],
    },
  });
}

test("a MongoDB-bound widget is built with query_mongo, and filters reach it as $match", () => {
  const text = renderDashboardPrompts(mongoModel()).get("dashboards/app/usage.prompt.md") ?? "";
  expect(text).toContain("- Data: MongoDB; query it with `query_mongo`, then `add_widget`.");
  expect(text).toContain('- "Kind" on Kind (Events), multiple values; it reaches MongoDB widgets');
  expect(text).toContain('- Only where: Kind (Events) = "click"');
  expect(text).toContain('- Limit: the first 5 rows by "Events"');
  expect(text).toContain("- Position: x 0, y 0, w 48, h 16");
});

test("a model without presentation has no prompts", () => {
  expect(renderDashboardPrompts(model("x", "metabase")).size).toBe(0);
});
