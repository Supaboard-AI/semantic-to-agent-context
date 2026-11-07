/**
 * The three conditions (docs/plans/benchmark.md §2): what the agent knows besides the question.
 * The context is built from the Metabase fixture with the real pipeline, as `s2ac build` would.
 */
import { PROFILES, renderContext } from "@s2ac/context-builder";
import { buildContext, coverageReport, IR_VERSION } from "@s2ac/core";
import { metabaseSampleModel } from "@s2ac/core/testing";

export const CONDITIONS = ["schema", "index", "tree"] as const;
export type Condition = (typeof CONDITIONS)[number];

/** The context tree for the Metabase sample: path → text. */
export function sampleContext(): Map<string, string> {
  const model = metabaseSampleModel();
  const { context, coverage } = buildContext([{ model, report: coverageReport(model, []) }]);
  return renderContext({
    context,
    coverage,
    profile: PROFILES.default,
    manifest: {
      manifest_version: 1,
      tool: { name: "s2ac", version: "benchmark" },
      schema_version: 1,
      ir_version: IR_VERSION,
      sources: [],
    },
  });
}

const INSTRUCTIONS = `You are a data analyst. You answer business questions by writing SQL for a DuckDB database.

- Use run_sql to explore the data and to check your query before you answer.
- When you have the answer, call submit_answer with the one SQL query whose result answers the question.
- If the data can't answer the question, call cannot_answer with the reason instead. Don't guess.
- Return numbers unrounded. Give ratios as fractions between 0 and 1, not percentages.`;

export function systemPrompt(
  condition: Condition,
  schema: string,
  context: ReadonlyMap<string, string>,
): string {
  const parts = [INSTRUCTIONS, `## Database schema\n\n${schema}`];
  if (condition !== "schema") {
    parts.push(`## Business context (INDEX.md)\n\n${context.get("INDEX.md") ?? ""}`);
  }
  if (condition === "tree") {
    parts.push(
      "More context files are linked from INDEX.md. Read any of them with read_context_file, using the path relative to INDEX.md (for example metrics/sample/revenue.md or ir-spec.md).",
    );
  }
  return parts.join("\n\n");
}
