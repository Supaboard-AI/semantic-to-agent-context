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

test("free-text list fields (FEEDBACK.BODY) keep no sample values, so the entity fits its budget", async () => {
  // The capture scrubs values to "value N"; a real 0.65 instance returns review paragraphs.
  const responses = await loadResponses(DIR);
  const review = "I bought this for my kitchen and it has held up well after months of daily use.";
  responses["GET https://metabase.test/api/field/28/values"] = {
    json: { field_id: 28, values: Array.from({ length: 20 }, (_, i) => [`${review} (${i})`]) },
  };
  const ctx = fixtureContext({ responses, env: { MB_KEY: "mb_test_key_for_fake_server" } });
  const result = await runSample(metabaseDriver, source, ctx);
  const body = result.normalized?.model.datasets
    .find((d) => d.id === "feedback")
    ?.fields.find((f) => f.id === "body");
  expect(body).toBeDefined();
  expect(body?.sample_values).toBeUndefined();
  expect(result.normalized?.report.entries.map((e) => [e.code, e.object.name])).toContainEqual([
    "mb.values_free_text",
    "FEEDBACK.BODY",
  ]);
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
