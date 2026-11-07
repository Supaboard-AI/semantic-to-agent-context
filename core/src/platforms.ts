/** Platforms the tool knows about. A platform listed here may not have a driver yet. */
export const PLATFORM_IDS = ["power-bi", "metabase", "tableau", "looker"] as const;

export type PlatformId = (typeof PLATFORM_IDS)[number];

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === "string" && (PLATFORM_IDS as readonly string[]).includes(value);
}

/** Display names, for text people and agents read. */
export const PLATFORM_NAMES: Record<PlatformId, string> = {
  "power-bi": "Power BI",
  metabase: "Metabase",
  tableau: "Tableau",
  looker: "Looker",
};
