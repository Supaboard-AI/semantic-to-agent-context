/**
 * Golden cases for the context builder: each renders the full file map for fixed models, and the
 * checked-in copy under `golden/<case>/` must match byte for byte. Regenerate with
 * `bun run gen:golden` and review the diff.
 */
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { buildContext, coverageReport, type SemanticModel } from "@s2ac/core";
import { metabaseSampleModel, salesModel } from "@s2ac/core/testing";
import { PROFILES, type ProfileId } from "../src/profiles.ts";
import { renderContext } from "../src/render.ts";

export const GOLDEN_DIR = join(import.meta.dir, "golden");

export const GOLDEN_CASES: Record<string, { models: () => SemanticModel[]; profile: ProfileId }> = {
  "metabase-sample": { models: () => [metabaseSampleModel()], profile: "default" },
  "metabase-sample-supaboard": { models: () => [metabaseSampleModel()], profile: "supaboard" },
  sales: { models: () => [salesModel()], profile: "default" },
  // Two sources: "Revenue" in Metabase and "Sales Amount" (synonym "revenue") in Power BI differ.
  // The Sales model also gets rules, so INDEX's rules and the glossary are covered.
  "metabase-and-sales": {
    models: () => {
      const sales = salesModel();
      sales.metrics = sales.metrics.map((m) =>
        m.id === "sales_amount" ? { ...m, ai_context: { synonyms: ["revenue"], examples: [] } } : m,
      );
      sales.ai_context = { instructions: "Amounts are in EUR.", synonyms: [], examples: [] };
      return [metabaseSampleModel(), sales];
    },
    profile: "default",
  },
};

export function renderCase(name: string): Map<string, string> {
  const spec = GOLDEN_CASES[name];
  if (spec === undefined) throw new Error(`unknown golden case "${name}"`);
  return renderModels(spec.models(), spec.profile);
}

export function renderModels(models: SemanticModel[], profile: ProfileId = "default") {
  const { context, coverage } = buildContext(
    models.map((model) => ({ model, report: coverageReport(model, []) })),
  );
  return renderContext({
    context,
    coverage,
    profile: PROFILES[profile],
    manifest: {
      manifest_version: 1,
      tool: { name: "s2ac", version: "0.0.0-test" },
      schema_version: 1,
      ir_version: 1,
      sources: [],
    },
  });
}

/** Every file under `dir`, as `/`-separated relative paths, sorted. */
export async function readTree(dir: string): Promise<Map<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split("\\").join("/"))
    .sort();
  return new Map(
    await Promise.all(
      files.map(async (f) => [f, await Bun.file(join(dir, f)).text()] as [string, string]),
    ),
  );
}
