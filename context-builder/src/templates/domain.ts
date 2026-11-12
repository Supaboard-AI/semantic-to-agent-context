/**
 * `domains/<model>.md`, or `domains/<model>/<domain>.md` for each domain of a split model
 * (docs/plans/context-builder.md §4).
 */
import { describeMetricExpr, Names, type Parameter, sortBy, type ValueNode } from "@s2ac/core";
import { anchor, cell, compactJson, table } from "../md.ts";
import type { DomainView, ModelView } from "./common.ts";

export function renderDomain(view: ModelView, domain: DomainView): string {
  const { model } = view;
  const { path } = domain;
  const inDomain = new Set(domain.datasets.map((d) => d.id));
  const used = new Set(domain.datasets.map((d) => d.binding.datasource));
  const datasources = domain.partial
    ? model.datasources.filter((d) => used.has(d.id))
    : model.datasources;
  const sources = sortBy(datasources, (d) => d.id).map((d) => {
    const location = [d.database, d.schema].filter(Boolean).join(".");
    return `${d.name} (${[d.kind, ...(location ? [`\`${location}\``] : []), d.mode].join(", ")})`;
  });

  const parts = [
    anchor(domain.anchor),
    `# Domain: ${domain.name} (\`${domain.id}\`)`,
    ...(model.description && !domain.partial ? [model.description] : []),
    [
      `- Source: ${view.platform}${domain.partial ? `, model ${model.name} (\`${model.id}\`), one of ${view.domains.length} domains` : ""}`,
      ...(sources.length > 0 ? [`- Data sources: ${sources.join("; ")}`] : []),
    ].join("\n"),
    "## Entities",
    table(
      ["Entity", "Description", "Key"],
      domain.datasets.map((d) => [
        `${view.entityLink(path, d)} \`${d.id}\``,
        cell(d.description),
        d.primary_key.join(", "),
      ]),
    ),
  ];

  const joins = view
    .joins()
    .filter((r) => !domain.partial || inDomain.has(r.from) || inDomain.has(r.to));
  if (joins.length > 0) {
    parts.push("## Joins", joins.map((r) => `- ${view.joinText(path, r)}`).join("\n"));
  }

  const metrics = domain.metrics.filter((m) => m.variant_of === undefined);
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

  // A filter on no dataset is listed in the first domain.
  const filters = sortBy(model.named_filters, (f) => f.id).filter(
    (f) =>
      !domain.partial ||
      (f.dataset === undefined ? domain === view.domains[0] : inDomain.has(f.dataset)),
  );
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

  // Calculation groups change what any metric means when one of their items is picked.
  const names = new Names(model);
  const groups = sortBy(model.calculation_groups, (g) => g.id).filter(
    (g) => !domain.partial || inDomain.has(g.dataset),
  );
  if (groups.length > 0) {
    parts.push(
      "## Calculation groups",
      groups
        .map((g) => {
          const on = view.dataset(g.dataset);
          const head = `- \`${g.id}\` ${g.name}${on ? ` (pick an item with ${view.entityLink(path, on)})` : ""}, precedence ${g.precedence}; each item rewrites the selected metric:`;
          const items = g.items.map(
            (i) =>
              `  - \`${i.id}\` ${i.name}: ${i.ir.op === "opaque" ? "DAX not translated" : cell(describeMetricExpr(i.ir, names))}${i.format ? ` (format \`${i.format}\`)` : ""}`,
          );
          return [head, ...items].join("\n");
        })
        .join("\n"),
    );
  }

  // Parameters belong to no dataset; a split model lists them in its first domain.
  const parameters =
    !domain.partial || domain === view.domains[0] ? sortBy(model.parameters, (p) => p.id) : [];
  if (parameters.length > 0) {
    parts.push(
      "## Parameters",
      parameters.map((p) => `- ${parameterText(view, path, p)}`).join("\n"),
    );
  }

  // One line each; the query lives in the example's own file, so the domain stays an index.
  if (domain.examples.length > 0) {
    parts.push(
      "## Examples",
      domain.examples
        .map((q) => {
          const uses = view.exampleUses(path, q);
          return `- ${view.exampleLink(path, q)}${uses ? `: ${uses}` : ""}`;
        })
        .join("\n"),
    );
  }
  return `${parts.join("\n\n")}\n`;
}

function valueText(v: ValueNode): string {
  if (v.op === "literal") return v.value === null ? "blank" : JSON.stringify(v.value);
  return v.op === "parameter" ? `parameter \`${v.parameter}\`` : "the current user";
}

function parameterText(view: ModelView, path: string, p: Parameter): string {
  const parts = [`\`${p.id}\` ${p.name}`];
  if (p.kind === "field") {
    const choices = p.choices.map((c) => {
      if ("metric" in c) {
        const m = view.metric(c.metric);
        return m ? view.metricLink(path, m) : `\`${c.metric}\``;
      }
      return `\`${c.field}\``;
    });
    parts.push(`switches the shown value between ${choices.join(", ")}`);
  } else {
    const details: string[] = [p.datatype];
    if (p.default) details.push(`default ${valueText(p.default)}`);
    if (p.allowed_values.length > 0)
      details.push(`one of ${p.allowed_values.map(valueText).join(", ")}`);
    if (p.range)
      details.push(
        `from ${p.range.min} to ${p.range.max}${p.range.step ? ` by ${p.range.step}` : ""}`,
      );
    parts.push(`a value (${details.join(", ")})`);
  }
  return `${parts.join(": ")}${p.description ? `. ${cell(p.description)}` : ""}`;
}
