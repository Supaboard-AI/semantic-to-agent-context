/**
 * The "Security" part of the hand-off (ADR-13, docs/plans/supaboard.md §1): the source's roles
 * as setup notes for Supaboard, which has `denied_tables` / `denied_columns` and agent
 * `access_users` but no row-level security. Role names only: models carry no members, and
 * e-mail addresses in filter text are masked.
 */
import { type Binding, type RowFilter, type SemanticModel, sortBy } from "@s2ac/core";

/** Markdown for the part's body, or `undefined` when no source has roles. */
export function securityReport(models: readonly SemanticModel[]): string | undefined {
  const sections: string[] = [];
  for (const model of sortBy(models, (m) => m.id)) {
    const roles = sortBy(model.security.roles, (r) => r.id);
    if (roles.length === 0) continue;
    const datasets = new Map(model.datasets.map((d) => [d.id, d]));
    const where = (dataset: string, field?: string): string => {
      const d = datasets.get(dataset);
      const f = field === undefined ? undefined : d?.fields.find((x) => x.id === field);
      const name = [d?.name ?? dataset, f?.name ?? field].filter(Boolean).join(" / ");
      const at =
        location(f?.binding ?? d?.binding, field !== undefined) ??
        (d?.native_query === undefined
          ? "warehouse table not known"
          : "read by the dataset's source query; deny the tables it reads");
      return `\`${field === undefined ? dataset : `${dataset}.${field}`}\` ${name} (${at})`;
    };

    const denied = (column: boolean) =>
      roles.flatMap((role) =>
        role.object_permissions
          .filter((p) => p.access === "none" && (p.field !== undefined) === column)
          .map((p) => `${where(p.dataset, p.field)}: hidden from ${role.name}`),
      );
    const scopes = roles.flatMap((role) =>
      role.row_filters
        .filter((f) => !f.dynamic)
        .map(
          (f) =>
            `${role.name} sees only the rows of ${where(f.dataset)} where ${filterText(f)}. Give its members an agent of their own (\`access_users\`) whose tables are limited to those rows, for example through a filtered view.`,
        ),
    );
    const checklist = roles.flatMap((role) =>
      role.row_filters
        .filter((f) => f.dynamic)
        .map(
          (f) =>
            `[ ] ${role.name}: the rows of ${where(f.dataset)} depend on who is asking: ${filterText(f)}. Supaboard can't filter by user yet; give each user (or group of users with the same rows) a separate agent scoped to their rows, or deny the table.`,
        ),
    );
    const groups: Array<[string, string[]]> = [
      [
        "Roles (members are not exported)",
        roles.map((r) => `${r.name} (\`${r.id}\`, model permission: ${r.model_permission})`),
      ],
      ["Suggested `denied_tables`", denied(false)],
      ["Suggested `denied_columns`", denied(true)],
      ["Role scope notes (fixed row filters)", scopes],
      ["Manual checklist (row filters that depend on the user)", checklist],
    ];
    sections.push(
      `# ${model.name} (\`${model.id}\`)`,
      ...groups
        .filter(([, items]) => items.length > 0)
        .map(([title, items]) => `${title}:\n${items.map((i) => `- ${i}`).join("\n")}`),
    );
  }
  if (sections.length === 0) return undefined;
  return [
    "Who may see what in the source BI tool. Supaboard doesn't enforce these rules on its own: they are set up by hand when the agents are created. Until then, don't show a role's hidden tables, columns or rows to people in that role.",
    ...sections,
  ].join("\n\n");
}

/** Where the warehouse holds it, as far as the binding knows. */
function location(binding: Binding | undefined, column: boolean): string | undefined {
  const known = binding?.status === "bound" || binding?.status === "inferred";
  const parts = [binding?.schema, binding?.table, column ? binding?.column : undefined];
  if (!known || parts.every((p) => p === undefined)) return undefined;
  return `warehouse: \`${parts.filter(Boolean).join(".")}\`${binding?.status === "inferred" ? ", inferred" : ""}`;
}

/** The source's own filter text, or the IR predicate when there is none. */
function filterText(filter: RowFilter): string {
  const text =
    filter.expressions.map((e) => `\`${e.expression}\` (${e.dialect})`).join(", ") ||
    `\`${JSON.stringify(filter.predicate)}\` (IR)`;
  // ponytail: e-mail is the PII a filter literal usually carries; widen if others show up.
  return text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>");
}
