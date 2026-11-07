/** Output profiles (ADR-14, docs/plans/context-builder.md §10). */

export const FILE_KINDS = [
  "index",
  "domain",
  "entity",
  "metric",
  "example",
  "glossary",
  "ir_spec",
  /** A Supaboard dashboard prompt (exporters/supaboard), passed in as an extra file. */
  "dashboard_prompt",
] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export const PROFILE_IDS = ["default", "supaboard"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export interface Profile {
  id: ProfileId;
  /** Maximum UTF-8 bytes per file kind; undefined means no budget (the size is still recorded). */
  budgets: Readonly<Record<FileKind, number | undefined>>;
  /** Title of the synonym file. Supaboard uses "glossary" for saved queries, so its profile avoids it. */
  glossaryTitle: string;
}

const KB = 1024;

const DEFAULT_BUDGETS: Profile["budgets"] = {
  index: 8 * KB,
  domain: 8 * KB,
  entity: 8 * KB,
  metric: 4 * KB,
  example: 4 * KB,
  glossary: 8 * KB,
  ir_spec: undefined,
  dashboard_prompt: undefined,
};

export const PROFILES: Readonly<Record<ProfileId, Profile>> = {
  default: { id: "default", budgets: DEFAULT_BUDGETS, glossaryTitle: "Glossary" },
  // Each metric file becomes one Supaboard knowledge doc. mem1 chunks it per heading (≤ ~2 KB per
  // chunk) and gives every chunk a header and a summary of the whole doc, so the default budget
  // holds (ADR-14, checked against mem1's ingest code 2026-10-23).
  supaboard: {
    id: "supaboard",
    budgets: DEFAULT_BUDGETS,
    glossaryTitle: "Terms and synonyms",
  },
};
