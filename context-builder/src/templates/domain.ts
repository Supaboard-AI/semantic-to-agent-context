/** `domains/<model>.md`: one domain per source model in v0 (docs/plans/context-builder.md §4). */
import { sortBy } from "@s2ac/core";
import { domainPath } from "../layout.ts";
import { anchor, cell, compactJson, table } from "../md.ts";
import type { ModelView } from "./common.ts";

export function renderDomain(view: ModelView): string {
  const { model } = view;
  const path = domainPath(model.id);
  const sources = sortBy(model.datasources, (d) => d.id).map((d) => {
    const location = [d.database, d.schema].filter(Boolean).join(".");
    return `${d.name} (${[d.kind, ...(location ? [`\`${location}\``] : []), d.mode].join(", ")})`;
  });

  const parts = [
    anchor(model.id),
    `# Domain: ${model.name} (\`${model.id}\`)`,
    ...(model.description ? [model.description] : []),
    [
      `- Source: ${view.platform}`,
      ...(sources.length > 0 ? [`- Data sources: ${sources.join("; ")}`] : []),
    ].join("\n"),
    "## Entities",
    table(
      ["Entity", "Description", "Key"],
      view.datasets.map((d) => [
        `${view.entityLink(path, d)} \`${d.id}\``,
        cell(d.description),
        d.primary_key.join(", "),
      ]),
    ),
  ];

  const joins = view.joins();
  if (joins.length > 0) {
    parts.push("## Joins", joins.map((r) => `- ${view.joinText(path, r)}`).join("\n"));
  }

  const metrics = view.metrics.filter((m) => m.variant_of === undefined);
  if (metrics.length > 0) {
    parts.push(
      "## Metrics",
      table(
        ["Metric", "Definition", "Variants"],
        metrics.map((m) => [
          `${view.metricLink(path, m)} \`${m.id}\``,
          cell(m.definition_en ?? m.description),
          m.variants
            .map((v) => {
              const variant = view.metric(v.metric);
              return variant ? view.metricLink(path, variant, v.kind) : v.kind;
            })
            .join(", "),
        ]),
      ),
    );
  }

  const filters = sortBy(model.named_filters, (f) => f.id);
  if (filters.length > 0) {
    parts.push(
      "## Named filters",
      filters
        .map((f) => {
          const on = f.dataset ? ` on ${f.dataset}` : "";
          return `- \`${f.id}\`${on}: ${cell(f.description ?? compactJson(f.predicate))}`;
        })
        .join("\n"),
    );
  }

  // One line each; the query lives in the example's own file, so the domain stays an index.
  if (view.examples.length > 0) {
    parts.push(
      "## Examples",
      view.examples
        .map((q) => {
          const uses = view.exampleUses(path, q);
          return `- ${view.exampleLink(path, q)}${uses ? `: ${uses}` : ""}`;
        })
        .join("\n"),
    );
  }
  return `${parts.join("\n\n")}\n`;
}
