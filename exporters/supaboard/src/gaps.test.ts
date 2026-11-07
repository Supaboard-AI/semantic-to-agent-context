import { expect, test } from "bun:test";
import { type CoverageEntry, coverageReport } from "@s2ac/core";
import { dataset, ir, metric, model } from "@s2ac/core/testing";
import { knownGaps } from "./gaps.ts";

const entry = (kind: CoverageEntry["kind"], name: string): CoverageEntry => ({
  kind,
  level: "warning",
  code: `pbi.${kind}`,
  object: { type: "measure", name },
  message: `${kind} message`,
});

test("lists what the agent can't answer, per source", () => {
  const sales = model("sales", "power-bi", {
    name: "Sales",
    datasources: [
      { id: "wh", name: "Warehouse", kind: "sqlserver", mode: "import" },
      { id: "live", name: "Live", kind: "postgres", mode: "direct" },
    ],
    datasets: [
      dataset("calendar", "Calendar", [], { binding: { status: "bi_only" } }),
      dataset("budget", "Budget", [], { binding: { status: "unbound" } }),
      dataset("orders", "Orders", [], { binding: { status: "bound", table: "orders" } }),
      dataset("clv", "CLV", [], {
        binding: { status: "unbound" },
        native_query: { language: "sql", text: "SELECT 1", origin: "source" },
      }),
    ],
    metrics: [
      metric("churn", "Churn", ir.opaque("not mapped")),
      metric("ltv", "LTV", ir.opaque("native"), {
        native_query: { language: "sql", text: "SELECT 1", origin: "source" },
      }),
    ],
  });
  const clean = model("clean", "metabase");
  const report = {
    ...coverageReport(sales, []),
    entries: [
      "blocker",
      "unmapped",
      "partial",
      "permission",
      "unsupported",
      "skipped",
      "pruned",
      "note",
    ].map((k) => entry(k as CoverageEntry["kind"], k)),
  };
  expect(knownGaps([sales, clean], [report, coverageReport(clean, [])])).toBe(
    [
      "What this context can't answer, or where numbers may differ; say so when a question touches these.",
      "# Sales (`sales`)",
      "No warehouse table (the BI tool defines it; don't query it by name):\n- `calendar` Calendar (bi_only)\n- `budget` Budget (unbound)",
      "Data held by the BI tool (numbers may differ from the warehouse):\n- `wh` Warehouse (import)",
      "Metrics with no definition to query (no IR and no native query):\n- `churn` Churn",
      "Not migrated:\n" +
        ["blocker", "unmapped", "partial", "permission", "unsupported"]
          .map((k) => `- ${k}, \`measure\` ${k}: ${k} message`)
          .join("\n"),
    ].join("\n\n"),
  );
  expect(knownGaps([clean], [coverageReport(clean, [])])).toBeUndefined();
});
