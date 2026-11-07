/** `entities/<model>/<dataset>.md`: one dataset, its fields, keys and joins. */
import { type Dataset, type Field, slugify, sortBy } from "@s2ac/core";
import { entityPath } from "../layout.ts";
import { anchor, cell, compactJson, FENCE_LANG, fence, table } from "../md.ts";
import { type ModelView, nativeQueryBlock } from "./common.ts";

export function renderEntity(view: ModelView, dataset: Dataset): string {
  const path = entityPath(view.model.id, dataset.id);
  const fields = view.visibleFields(dataset);
  const definedByQuery = dataset.native_query !== undefined;
  const facts = [
    `- Domain: ${view.domainLink(path, dataset)}`,
    definedByQuery
      ? `- Binding: defined by the query below, on ${view.datasource(dataset.binding.datasource)?.name ?? "an unknown data source"}`
      : `- Binding: ${view.bindingText(dataset.binding)}`,
    ...(dataset.primary_key.length > 0 ? [`- Primary key: ${dataset.primary_key.join(", ")}`] : []),
    ...view.joins(dataset.id).map((r) => `- Join: ${view.joinText(path, r)}`),
    ...(dataset.ai_context?.synonyms.length
      ? [`- Synonyms: ${dataset.ai_context.synonyms.join(", ")}`]
      : []),
    ...(dataset.certification && dataset.certification.status !== "none"
      ? [`- Status: ${dataset.certification.status}`]
      : []),
  ];

  const parts = [
    anchor(dataset.id),
    `# Entity: ${dataset.name} (\`${dataset.id}\`)`,
    ...(dataset.description ? [dataset.description] : []),
    facts.join("\n"),
    table(
      ["Field", "Type", "Meaning", "Notes"],
      fields.map((f) => [
        fieldLabel(f),
        f.datatype,
        cell(f.description),
        cell(fieldNotes(view, dataset, f).join("; ")),
      ]),
    ),
  ];

  const calculated = fields.filter((f) => f.kind === "calculated");
  if (calculated.length > 0) {
    parts.push(
      "## Calculated fields",
      ...calculated.map((f) => {
        const ir = f.ir ? `\n${fence("json", compactJson(f.ir))}` : "";
        const original = f.expressions[0]
          ? `\n${fence(FENCE_LANG[f.expressions[0].dialect] ?? "", f.expressions[0].expression)}`
          : "";
        return `- \`${f.id}\`${ir}${original}`;
      }),
    );
  }

  const filters = sortBy(
    view.model.named_filters.filter((f) => f.dataset === dataset.id),
    (f) => f.id,
  );
  if (filters.length > 0) {
    parts.push(
      "## Named filters",
      filters
        .map((f) => {
          const text = f.description ? `${f.name}: ${f.description}` : f.name;
          return `- \`${f.id}\` ${cell(text)}\n  ${fence("json", compactJson(f.predicate)).replace(/\n/g, "\n  ")}`;
        })
        .join("\n"),
    );
  }

  if (dataset.native_query !== undefined) {
    parts.push(nativeQueryBlock(view, dataset.native_query, "Defined by query"));
  }
  return `${parts.join("\n\n")}\n`;
}

/** The field ID (what IR references use), plus its name when the name isn't just the ID. */
function fieldLabel(f: Field): string {
  const name = f.label ?? f.name;
  return slugify(name) === f.id ? `\`${f.id}\`` : `\`${f.id}\` (${cell(name)})`;
}

function fieldNotes(view: ModelView, dataset: Dataset, f: Field): string[] {
  const notes: string[] = [];
  if (dataset.primary_key.includes(f.id)) notes.push("primary key");
  for (const r of view.joins(dataset.id)) {
    const i = r.from === dataset.id ? r.from_columns.indexOf(f.id) : -1;
    const target = r.to_columns[i];
    if (target !== undefined) notes.push(`→ ${r.to}.${target}`);
  }
  const semantic = semanticHint(f.semantic_type);
  if (semantic !== undefined) notes.push(semantic);
  else if (f.dimension?.is_time) notes.push("time");
  if (f.kind === "calculated") notes.push("calculated");
  if (f.ai_context?.synonyms.length) notes.push(`synonyms: ${f.ai_context.synonyms.join(", ")}`);
  if (f.sample_values?.length) notes.push(`values: ${f.sample_values.join(", ")}`);
  if (f.hidden) notes.push("hidden");
  if (dataset.native_query === undefined && f.binding.status !== "bound") {
    notes.push(f.binding.status === "bi_only" ? "BI-only" : f.binding.status);
  }
  return notes;
}

/** `type/CreationTimestamp` → `creation timestamp`; keys are already said by the notes. */
function semanticHint(type: string | undefined): string | undefined {
  if (type === undefined) return undefined;
  const name = type.replace(/^type\//, "");
  if (name === "PK" || name === "FK") return undefined;
  return name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}
