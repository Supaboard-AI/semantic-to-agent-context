/** `INDEX.md`: the always-loaded entry point (docs/plans/context-builder.md §5). */
import { type Conflict, type Context, compareCodeUnits, type Metric, metricRank } from "@s2ac/core";
import {
  entityPath,
  GLOSSARY_PATH,
  INDEX_PATH,
  IR_SPEC_PATH,
  link,
  metricPath,
} from "../layout.ts";
import { capList, cell, table } from "../md.ts";
import type { ModelView } from "./common.ts";

/** Rows in the metric table; the rest are reachable through the domain files. */
export const INDEX_METRIC_ROWS = 30;
const DOMAIN_ENTITY_NAMES = 8;

export function renderIndex(
  views: readonly ModelView[],
  context: Pick<Context, "conflicts" | "shared_entities">,
  hasGlossary: boolean,
): string {
  const path = INDEX_PATH;
  const only = views.length === 1 ? views[0] : undefined;
  const entities = views.reduce((n, v) => n + v.datasets.length, 0);
  const metricCount = views.reduce((n, v) => n + v.metrics.length, 0);
  const sources = views.map((v) => `${v.platform} source \`${v.model.id}\``).join(", ");

  const parts = [
    `# ${only?.model.name ?? "Semantic layer"}: agent context`,
    [
      `> Semantic layer from ${sources}: ${entities} entities, ${metricCount} metrics.`,
      `> Each metric file has the metric's IR; ${link("ir-spec.md", path, IR_SPEC_PATH)} says how to turn IR into a query.`,
    ].join("\n"),
    "## How to use",
    [
      "- Find the metric below or in a domain file, open its file, and write the query from its IR and field bindings.",
      "- If a metric isn't listed, say so. Don't invent one.",
      "- If a metric has no complete IR, follow its file's instructions. Never guess its logic.",
      ...(hasGlossary
        ? [
            `- ${link(GLOSSARY_PATH, path, GLOSSARY_PATH)} maps synonyms to metrics, entities and fields.`,
          ]
        : []),
    ].join("\n"),
  ];

  const rules = views.flatMap((v) => {
    const text = v.model.ai_context?.instructions?.trim();
    if (!text) return [];
    return [views.length === 1 ? text : `**${v.model.name}:** ${text}`];
  });
  if (rules.length > 0) parts.push("## Rules", rules.join("\n\n"));

  // Base metrics only; variants are named in the definition cell. Hidden metrics are helpers.
  const ranked = views
    .flatMap((v) =>
      v.metrics
        .filter((m) => m.variant_of === undefined && !m.hidden)
        .map((metric) => ({ view: v, metric })),
    )
    .sort(
      (a, b) =>
        metricRank()(a.metric, b.metric) || compareCodeUnits(a.view.model.id, b.view.model.id),
    );
  if (ranked.length > 0) {
    parts.push(
      "## Metrics",
      table(
        ["Metric", "Definition", "Domain"],
        ranked
          .slice(0, INDEX_METRIC_ROWS)
          .map(({ view, metric }) => [
            view.metricLink(path, metric),
            cell(definitionCell(metric)),
            view.domainLink(path, metric),
          ]),
      ),
    );
    if (ranked.length > INDEX_METRIC_ROWS) {
      parts.push(
        `${ranked.length - INDEX_METRIC_ROWS} more metrics are listed in the domain files.`,
      );
    }
  }

  // Cross-source facts from core's merge and conflicts passes; only when there are several sources.
  const byId = new Map(views.map((v) => [v.model.id, v]));
  const platformOf = (model: string) => byId.get(model)?.platform ?? model;
  if (context.conflicts.length > 0) {
    parts.push(
      "## Terms in more than one source",
      context.conflicts
        .map((c) => {
          const metrics = c.metrics.map(
            (m) =>
              `${link(m.name, path, metricPath(m.model, m.id))} (${platformOf(m.model)} \`${m.model}\`)`,
          );
          return `- "${c.term}": ${metrics.join(", ")}: ${CONFLICT_TEXT[c.status]}`;
        })
        .join("\n"),
    );
  }
  if (context.shared_entities.length > 0) {
    parts.push(
      "## Tables in more than one source",
      context.shared_entities
        .map((s) => {
          const datasets = s.datasets.map((d) => {
            const rendered = byId.get(d.model)?.datasets.some((x) => x.id === d.id);
            const name = rendered ? link(d.id, path, entityPath(d.model, d.id)) : d.id;
            return `${name} (\`${d.model}\`)`;
          });
          return `- \`${s.physical}\`: ${datasets.join(", ")}`;
        })
        .join("\n"),
    );
  }

  parts.push(
    "## Domains",
    views
      .flatMap((v) =>
        v.domains.map((d) => {
          const names = capList(
            d.datasets.map((x) => x.id),
            DOMAIN_ENTITY_NAMES,
          );
          return `- ${link(d.name, path, d.path)}: ${names}; ${d.metrics.length} metrics`;
        }),
      )
      .join("\n"),
  );
  return `${parts.join("\n\n")}\n`;
}

const CONFLICT_TEXT: Record<Conflict["status"], string> = {
  agree: "**agree**: same definition over the same columns.",
  differ: "**differ**. Ask the user which one they mean.",
  unknown: "**can't be compared** automatically. Check both definitions before answering.",
};

function definitionCell(metric: Metric): string {
  const text = metric.definition_en ?? metric.description ?? "";
  if (metric.variants.length === 0) return text;
  return `${text} Variants: ${metric.variants.map((v) => v.kind).join(", ")}.`;
}
