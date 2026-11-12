// Power BI driver and DAX parser (docs/task-manager.md item 5, docs/plans/platforms.md §10).
import type { PlatformDriver } from "@s2ac/core";
import { createExtract, type ExtractOptions } from "./extract.ts";
import { normalize } from "./normalize.ts";
import type { PbiPayload } from "./payload.ts";
import {
  extractPresentation,
  normalizePresentation,
  type PbiPresentationPayload,
} from "./presentation.ts";

export { parseDax, parseDaxQuery } from "./dax/parser.ts";
export { DaxToIr } from "./dax/to-ir.ts";
export type { PbiPayload } from "./payload.ts";
export type { PbiPresentationPayload } from "./presentation.ts";

/** A driver with its own clock, so tests can poll long-running operations instantly. */
export function createPowerBiDriver(
  options: ExtractOptions = {},
): PlatformDriver<PbiPayload, PbiPresentationPayload> {
  return {
    platform: "power-bi",
    extract: createExtract(options),
    normalize,
    extractPresentation,
    normalizePresentation,
  };
}

export const powerBiDriver = createPowerBiDriver();
