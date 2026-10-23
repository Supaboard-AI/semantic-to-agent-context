import { expect, test } from "bun:test";
import {
  type CoverageEntry,
  coverageCounts,
  coverageReport,
  redactUrls,
  sortCoverage,
} from "./driver.ts";
import { salesModel } from "./testing/index.ts";

test("coverageCounts derives counts from the model", () => {
  expect(coverageCounts(salesModel())).toEqual({
    datasets: 6,
    fields: 20,
    relationships: 5,
    metrics: 16,
    metrics_by_ir: { complete: 15, partial: 0, opaque: 1 },
    metrics_with_native_query: 0,
    verified_queries: 1,
    roles: 1,
    reports: 1,
    visuals: 2,
  });
});

test("sortCoverage orders errors first, then by kind, code and object", () => {
  const entry = (
    level: CoverageEntry["level"],
    kind: CoverageEntry["kind"],
    code: string,
    name: string,
  ) => ({
    kind,
    level,
    code,
    object: { type: "metric", name },
    message: "",
  });
  const sorted = sortCoverage([
    entry("info", "note", "b", "x"),
    entry("warning", "unmapped", "a", "y"),
    entry("error", "permission", "z", "z"),
    entry("warning", "blocker", "c", "b"),
    entry("warning", "blocker", "c", "a"),
  ]);
  expect(sorted.map((e) => `${e.level}/${e.kind}/${e.object.name}`)).toEqual([
    "error/permission/z",
    "warning/blocker/a",
    "warning/blocker/b",
    "warning/unmapped/y",
    "info/note/x",
  ]);
});

test("coverageReport carries the source and platform", () => {
  const report = coverageReport(salesModel(), []);
  expect(report.source).toBe("sales");
  expect(report.platform).toBe("power-bi");
  expect(report.entries).toEqual([]);
});

test("coverage text never carries URL credentials or query strings", () => {
  expect(
    redactUrls(
      "GET https://user:pw@api.example.com/v1/items?token=abc#x failed; see http://localhost:3000/a?b=1",
    ),
  ).toBe("GET https://api.example.com/v1/items failed; see http://localhost:3000/a");
  const report = coverageReport(salesModel(), [
    {
      kind: "permission",
      level: "warning",
      code: "x",
      object: { type: "workspace", name: "https://h.example.com/w?key=1" },
      message: "403 from https://h.example.com/api?access_token=s3cret",
    },
  ]);
  expect(JSON.stringify(report)).not.toContain("s3cret");
  expect(report.entries[0]?.object.name).toBe("https://h.example.com/w");
});
