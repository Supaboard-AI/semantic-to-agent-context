import { expect, test } from "bun:test";
import { join } from "node:path";
import type { SourceConfig } from "@s2ac/core";
import { metabaseSampleModel } from "@s2ac/core/testing";
import { fixtureContext, loadResponses, runSample } from "@s2ac/platforms-shared/testing";
import { metabaseDriver } from "./index.ts";

const SAMPLE = join(import.meta.dir, "../../../fixtures/metabase/sample-database");
const KEY = "mb_test_key_for_fake_server";

const source: SourceConfig = {
  id: "sample",
  platform: "metabase",
  input: { kind: "api", url: "https://metabase.test/" },
  credentials: { api_key: { env: "MB_KEY" } },
};

async function sample() {
  const ctx = fixtureContext({ responses: await loadResponses(SAMPLE), env: { MB_KEY: KEY } });
  return { ctx, result: await runSample(metabaseDriver, source, ctx) };
}

test("the Sample Database normalizes to the hand-built fixture model", async () => {
  const { result } = await sample();
  expect(result.problems).toEqual([]);
  expect(result.normalized?.model).toEqual(metabaseSampleModel());
});

test("coverage names what was left out and why", async () => {
  const { result } = await sample();
  // The hand-written sample answers 404 for Data Studio, like Metabase before 0.59.
  expect(result.raw.gaps.map((g) => g.code)).toEqual(["mb.no_data_studio"]);
  expect(result.normalized?.report.entries.map((e) => [e.code, e.object.name, e.message])).toEqual([
    [
      "mb.native_metric",
      "Repeat customer rate",
      "a native SQL metric: kept as its query, with no IR",
    ],
    [
      "mb.questions_skipped",
      "saved questions",
      "1 saved question(s) don't aggregate a metric and were left out",
    ],
    ["mb.values_capped", "PEOPLE.STATE", "more than 20 distinct values; the first 20 are kept"],
    ["mb.sensitive_field", "PEOPLE.PASSWORD", "left out: sensitive in Metabase"],
  ]);
});

test("extract sends the API key, compiles only what it needs, and keeps it out of the bundle", async () => {
  const { ctx, result } = await sample();
  expect(ctx.requests).toEqual([
    "GET https://metabase.test/api/database",
    "GET https://metabase.test/api/database/1/metadata",
    // Values of the four `list` fields; PEOPLE.PASSWORD is sensitive and never asked for.
    "GET https://metabase.test/api/field/29/values",
    "GET https://metabase.test/api/field/43/values",
    "GET https://metabase.test/api/field/44/values",
    "GET https://metabase.test/api/field/52/values",
    "GET https://metabase.test/api/segment",
    "GET https://metabase.test/api/card?f=all",
    "GET https://metabase.test/api/measure",
    "GET https://metabase.test/api/glossary",
    // Metrics 12–15 (16 is native), then the two questions that use a metric; not 23.
    ...Array(6).fill("POST https://metabase.test/api/dataset/native"),
    // extractPresentation; the archived dashboard 2 isn't read.
    "GET https://metabase.test/api/dashboard",
    "GET https://metabase.test/api/dashboard/1",
  ]);
  expect(JSON.stringify(result.raw)).not.toContain(KEY);
  expect(Object.keys(result.raw.payload as object)).toEqual([
    "databases",
    "segments",
    "cards",
    "compiled",
    "field_values",
  ]);
});

test("file input is refused with a clear message", async () => {
  const ctx = fixtureContext({ env: { MB_KEY: KEY } });
  await expect(
    metabaseDriver.extract({ ...source, input: { kind: "files", path: "/x" } }, ctx),
  ).rejects.toThrow('source "sample": the Metabase driver reads the API; set `url`');
});

test("dashboards become reports, tabs pages, dashcards visuals, filters slicers", async () => {
  const { result } = await sample();
  const reports = result.presentation?.presentation.reports ?? [];
  expect(reports.map((r) => [r.id, r.usage?.views, r.pages.map((p) => [p.id, p.ordinal])])).toEqual(
    [
      [
        "sales_overview",
        57,
        [
          ["overview", 0],
          ["orders", 1],
        ],
      ],
    ],
  );
  const [overview, orders] = reports[0]?.pages ?? [];
  expect(overview?.slicers.map((s) => [s.field, s.mode])).toEqual([
    ["products.category", "multi"],
    ["orders.created_at", "relative_date"],
  ]);
  expect(
    overview?.visuals.map((v) => [
      v.type,
      v.source_type,
      v.title,
      v.measures,
      v.dimensions,
      v.layout,
    ]),
  ).toEqual([
    ["card", "scalar", "Revenue", [{ metric: "revenue" }], [], { x: 0, y: 0, width: 6, height: 3 }],
    [
      "column",
      "bar",
      "Revenue by category",
      [{ metric: "revenue" }],
      ["products.category"],
      { x: 6, y: 0, width: 12, height: 6 },
    ],
    ["text", "text", undefined, [], [], { x: 0, y: 3, width: 6, height: 3 }],
  ]);
  expect(orders?.visuals.map((v) => [v.id, v.top_n])).toEqual([
    ["recent_orders", { n: 10 }],
    ["customer_lifetime_value", undefined],
  ]);
  expect(result.presentation?.entries.map((e) => [e.code, e.object.name])).toEqual([
    ["mb.parameter_unmapped", "Sales overview / Vendor search"],
    ["mb.native_visual", "Sales overview / Customer lifetime value"],
  ]);
});
