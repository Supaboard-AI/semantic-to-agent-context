import type { PlatformDriver, PlatformId } from "@s2ac/core";
import { metabaseDriver } from "@s2ac/metabase";
import { powerBiDriver } from "@s2ac/power-bi";
import { tableauDriver } from "@s2ac/tableau";

export type DriverRegistry = ReadonlyMap<PlatformId, PlatformDriver>;

/** Platforms with a working driver; each new driver registers here. */
export const DRIVERS: DriverRegistry = new Map<PlatformId, PlatformDriver>([
  ["metabase", metabaseDriver as PlatformDriver],
  ["power-bi", powerBiDriver as PlatformDriver],
  ["tableau", tableauDriver as PlatformDriver],
]);
