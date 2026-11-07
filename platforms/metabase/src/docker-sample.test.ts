// Replays a capture from a real Metabase 0.65 in Docker (fixtures/metabase/docker-sample/SOURCE.md):
// MBQL 5 everywhere, Data Studio measures and glossary, real field values, example dashboards.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { type SourceConfig, stableStringify } from "@s2ac/core";
import { fixtureContext, golden, loadResponses, runSample } from "@s2ac/platforms-shared/testing";
import { metabaseDriver } from "./index.ts";

const DIR = join(import.meta.dir, "../../../fixtures/metabase/docker-sample");
const source: SourceConfig = {
  id: "sample",
  platform: "metabase",
  input: { kind: "api", url: "https://metabase.test" },
  credentials: { api_key: { env: "MB_KEY" } },
};

async function replay() {
  const ctx = fixtureContext({
    responses: await loadResponses(DIR),
    env: { MB_KEY: "mb_test_key_for_fake_server" },
  });
  return runSample(metabaseDriver, source, ctx);
}

test("a real Metabase 0.65 capture normalizes cleanly (golden)", async () => {
  const result = await replay();
  expect(result.problems).toEqual([]);
  const text = `${stableStringify({
    model: result.normalized?.model,
    presentation: result.presentation?.presentation,
    coverage: [
      ...result.raw.gaps,
      ...(result.normalized?.report.entries ?? []),
      ...(result.presentation?.entries ?? []),
    ],
  })}\n`;
  expect(text).toBe(await golden(join(DIR, "normalized.golden.json"), text));
});

test("every MBQL 5 metric, the measure and the MBQL 5 segment map completely", async () => {
  const model = (await replay()).normalized?.model;
  expect(model?.metrics.filter((m) => m.ir.op === "opaque").map((m) => m.id)).toEqual([]);
  const measure = model?.metrics.find((m) => m.origin?.key?.startsWith("measure:"));
  expect(measure).toMatchObject({
    id: "order_revenue",
    ir: { op: "aggregate", agg: "sum", expr: { op: "field", field: "orders.total" } },
    native_query: { language: "sql", origin: "bi_compiled" },
  });
  expect(model?.named_filters.map((f) => [f.id, f.predicate.op])).toEqual([
    ["large_orders", "compare"],
  ]);
  expect(model?.glossary?.map((g) => g.term)).toEqual(["AOV"]);
  // Field values come through (scrubbed in the capture), capped at 20.
  const category = model?.datasets
    .find((d) => d.id === "products")
    ?.fields.find((f) => f.id === "category");
  expect(category?.sample_values).toHaveLength(4);
});

test("dashboards keep their tabs, and multi-stage cards keep their first stage", async () => {
  const result = await replay();
  const reports = result.presentation?.presentation.reports ?? [];
  expect(reports.map((r) => [r.id, r.pages.map((p) => p.id)])).toEqual([
    ["e_commerce_insights", ["overview", "portfolio_performance", "website_analysis"]],
    ["sales_overview", ["overview", "orders"]],
  ]);
  const codes = result.presentation?.entries.map((e) => e.code) ?? [];
  expect(codes).toContain("mb.later_stages");
  expect(codes.filter((c) => c === "mb.native_visual")).toHaveLength(1);
});
