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
  expect(result.raw.gaps).toEqual([]);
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
    ["mb.sensitive_field", "PEOPLE.PASSWORD", "left out: sensitive in Metabase"],
  ]);
});

test("extract sends the API key, compiles only what it needs, and keeps it out of the bundle", async () => {
  const { ctx, result } = await sample();
  expect(ctx.requests).toEqual([
    "GET https://metabase.test/api/database",
    "GET https://metabase.test/api/database/1/metadata",
    "GET https://metabase.test/api/segment",
    "GET https://metabase.test/api/card?f=all",
    // Metrics 12–15 (16 is native), then the two questions that use a metric; not 23.
    ...Array(6).fill("POST https://metabase.test/api/dataset/native"),
  ]);
  expect(JSON.stringify(result.raw)).not.toContain(KEY);
  expect(Object.keys(result.raw.payload as object)).toEqual([
    "databases",
    "segments",
    "cards",
    "compiled",
  ]);
});

test("file input is refused with a clear message", async () => {
  const ctx = fixtureContext({ env: { MB_KEY: KEY } });
  await expect(
    metabaseDriver.extract({ ...source, input: { kind: "files", path: "/x" } }, ctx),
  ).rejects.toThrow('source "sample": the Metabase driver reads the API; set `url`');
});
