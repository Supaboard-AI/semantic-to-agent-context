/** The raw bundle the Power BI driver hands from `extract` to `normalize` (ADR-1). */
import type { ScannerDataset } from "./scanner.ts";

/** A PBIP folder or a Fabric `getDefinition` result: the same files either way. */
export const FORMAT_TMDL = "pbip-tmdl";
/** The Admin Scanner fallback: lossy, but needs no write permission on the model. */
export const FORMAT_SCANNER = "pbi-scanner";

export interface PbiPayload {
  /** The semantic model's display name. */
  name: string;
  /**
   * Text files of the semantic model, keyed by path relative to the model folder
   * (`definition/tables/Sales.tmdl`, `Copilot/schema.json`). Empty for the Scanner.
   */
  files: Record<string, string>;
  /** Set for the Scanner fallback. Role members are dropped at the door. */
  scanner?: ScannerDataset;
}

/** Files of the model that `normalize` reads; the rest (`diagramLayout.json`, `.pbi/`) are left out. */
export function isModelFile(path: string): boolean {
  return (path.startsWith("definition/") && path.endsWith(".tmdl")) || path.startsWith("Copilot/");
}
