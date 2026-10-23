/** Output profiles (ADR-14, docs/plans/context-builder.md §10). */

export const FILE_KINDS = [
  "index",
  "domain",
  "entity",
  "metric",
  "example",
  "glossary",
  "ir_spec",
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
};

export const PROFILES: Readonly<Record<ProfileId, Profile>> = {
  default: { id: "default", budgets: DEFAULT_BUDGETS, glossaryTitle: "Glossary" },
  // Each metric file becomes one Supaboard knowledge doc; ≤ ~1.5 KB survives its re-chunking.
  supaboard: {
    id: "supaboard",
    budgets: { ...DEFAULT_BUDGETS, metric: 1536 },
    glossaryTitle: "Terms and synonyms",
  },
};
