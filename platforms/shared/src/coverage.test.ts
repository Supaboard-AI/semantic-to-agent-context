import { describe, expect, test } from "bun:test";
import { salesModel } from "@s2ac/core/testing";
import { CoverageCollector } from "./coverage.ts";
import { HttpError } from "./http.ts";

const table = (name: string) => ({ type: "table", name });

describe("CoverageCollector", () => {
  test("prefixes codes, applies default levels and sorts", () => {
    const c = new CoverageCollector("pbi")
      .note("model_size", { type: "model", name: "Sales" }, "120 tables")
      .blocker("import_mode", table("Sales"), "Import mode with no reachable source")
      .unmapped("dax_opaque", { type: "metric", id: "margin", name: "Margin" }, "kept as opaque");
    expect(c.entries().map((e) => [e.level, e.kind, e.code])).toEqual([
      ["error", "blocker", "pbi.import_mode"],
      ["warning", "unmapped", "pbi.dax_opaque"],
      ["info", "note", "pbi.model_size"],
    ]);
  });

  test("rejects codes that aren't slugs and the reserved pruned kind", () => {
    const c = new CoverageCollector("mb");
    expect(() => c.note("Bad-Code", table("x"), "m")).toThrow("not a slug");
    expect(() => c.add("pruned" as "note", "x", table("x"), "m")).toThrow("prune pass");
    expect(() => new CoverageCollector("Power BI")).toThrow("not a slug");
  });

  test("keeps identical entries once", () => {
    const c = new CoverageCollector("tab");
    c.skipped("hidden", table("A"), "hidden").skipped("hidden", table("A"), "hidden");
    expect(c.entries()).toHaveLength(1);
  });

  test("collapses noisy skipped entries per code and object type", () => {
    const c = new CoverageCollector("pbi");
    for (let i = 12; i >= 1; i--) {
      c.skipped(
        "auto_date_table",
        table(`LocalDateTable_${String(i).padStart(2, "0")}`),
        "auto date table",
      );
    }
    c.skipped("hidden", table("Helper"), "hidden helper table");
    expect(c.entries()).toEqual([
      {
        kind: "skipped",
        level: "info",
        code: "pbi.auto_date_table",
        object: { type: "table", name: "12 objects" },
        message:
          "auto date table (LocalDateTable_01, LocalDateTable_02, LocalDateTable_03, LocalDateTable_04, LocalDateTable_05, … +7 more)",
      },
      {
        kind: "skipped",
        level: "info",
        code: "pbi.hidden",
        object: { type: "table", name: "Helper" },
        message: "hidden helper table",
      },
    ]);
  });

  test("maps HTTP failures to permission and partial entries", () => {
    const c = new CoverageCollector("mb");
    const obj = { type: "collection", name: "Finance" };
    c.httpError(new HttpError("GET", "https://bi.example/api/collection/4/items?x=1", 403), obj);
    c.httpError(new HttpError("GET", "https://bi.example/api/card/9", 404), obj);
    c.httpError(new HttpError("GET", "https://bi.example/api/card/9", 502), obj);
    c.httpError(new TypeError("fetch failed"), obj);
    expect(c.entries().map((e) => `${e.kind} ${e.code}: ${e.message}`)).toEqual([
      "partial mb.http_error: GET /api/card/9 returned 502; read skipped",
      "partial mb.http_error: request failed (TypeError); read skipped",
      "partial mb.http_not_found: GET /api/card/9 returned 404; the object was not found",
      "permission mb.http_forbidden: GET /api/collection/4/items returned 403; the credential can't read this object",
    ]);
  });

  test("records truncated pagination, not complete walks", () => {
    const c = new CoverageCollector("tab");
    const obj = { type: "list", name: "published datasources" };
    c.pagination({ items: [1, 2], pages: 1, complete: true }, obj);
    expect(c.entries()).toEqual([]);
    c.pagination({ items: [1, 2], pages: 1, complete: false }, obj);
    expect(c.entries()[0]?.message).toBe("only the first 2 item(s) in 1 page(s) were read");
  });

  test("report() counts from the model", () => {
    const model = salesModel();
    const report = new CoverageCollector("pbi").note("x", table("t"), "m").report(model);
    expect(report.source).toBe(model.id);
    expect(report.counts.metrics).toBe(model.metrics.length);
  });
});
