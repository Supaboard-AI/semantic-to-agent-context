/**
 * The "Known gaps" part of the hand-off (docs/plans/supaboard.md §1): what the context can't
 * answer, or where numbers may differ, per source. Built from the models' bindings and the
 * coverage report, which the context tree doesn't render.
 */
import {
  type CoverageKind,
  type CoverageReport,
  irStatus,
  type SemanticModel,
  sortBy,
} from "@s2ac/core";

/** Coverage kinds that cost the agent an answer; `skipped`, `pruned` and `note` don't. */
const LOST: ReadonlySet<CoverageKind> = new Set([
  "blocker",
  "unmapped",
  "partial",
  "permission",
  "unsupported",
]);

/** Markdown for the part's body, or `undefined` when no source has a gap. */
export function knownGaps(
  models: readonly SemanticModel[],
  coverage: readonly CoverageReport[],
): string | undefined {
  const sections: string[] = [];
  for (const model of sortBy(models, (m) => m.id)) {
    const groups: Array<[string, string[]]> = [
      [
        "No warehouse table (the BI tool defines it; don't query it by name)",
        model.datasets
          // A query-defined dataset (a Metabase model) is reachable through its query.
          .filter(
            (d) =>
              (d.binding.status === "unbound" || d.binding.status === "bi_only") &&
              d.native_query === undefined,
          )
          .map((d) => `\`${d.id}\` ${d.name} (${d.binding.status})`),
      ],
      [
        "Data held by the BI tool (numbers may differ from the warehouse)",
        model.datasources
          .filter((d) => d.mode === "import" || d.mode === "extract")
          .map((d) => `\`${d.id}\` ${d.name} (${d.mode})`),
      ],
      [
        "Metrics with no definition to query (no IR and no native query)",
        model.metrics
          .filter((m) => irStatus(m.ir) === "opaque" && m.native_query === undefined)
          .map((m) => `\`${m.id}\` ${m.name}`),
      ],
      [
        "Not migrated",
        (coverage.find((r) => r.source === model.id)?.entries ?? [])
          .filter((e) => LOST.has(e.kind))
          .map((e) => `${e.kind}, \`${e.object.type}\` ${e.object.name}: ${e.message}`),
      ],
    ];
    const present = groups.filter(([, items]) => items.length > 0);
    if (present.length === 0) continue;
    sections.push(
      `# ${model.name} (\`${model.id}\`)`,
      ...present.map(([title, items]) => `${title}:\n${items.map((i) => `- ${i}`).join("\n")}`),
    );
  }
  if (sections.length === 0) return undefined;
  return [
    "What this context can't answer, or where numbers may differ; say so when a question touches these.",
    ...sections,
  ].join("\n\n");
}
