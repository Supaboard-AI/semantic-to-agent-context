// Tableau driver and calculation parser (docs/task-manager.md item 11, docs/plans/platforms.md §11).
import type { PlatformDriver } from "@s2ac/core";
import { extract } from "./extract.ts";
import { normalize } from "./normalize.ts";
import type { TableauPayload } from "./payload.ts";
import {
  extractPresentation,
  normalizePresentation,
  type TableauPresentationPayload,
} from "./presentation.ts";

export { parseCalc } from "./calc/parser.ts";
export { CalcToIr } from "./calc/to-ir.ts";
export type { TableauPayload } from "./payload.ts";
export type { TableauPresentationPayload } from "./presentation.ts";

export const tableauDriver: PlatformDriver<TableauPayload, TableauPresentationPayload> = {
  platform: "tableau",
  extract,
  normalize,
  extractPresentation,
  normalizePresentation,
};
