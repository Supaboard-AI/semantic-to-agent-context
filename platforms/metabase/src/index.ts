// Metabase driver (docs/task-manager.md item 6, docs/plans/platforms.md §9).
import type { PlatformDriver } from "@s2ac/core";
import type { MetabasePayload } from "./api.ts";
import { extract } from "./extract.ts";
import { normalize } from "./normalize.ts";

export { type MetabasePayload, trimResponse } from "./api.ts";

export const metabaseDriver: PlatformDriver<MetabasePayload> = {
  platform: "metabase",
  extract,
  normalize,
};
