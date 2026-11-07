import {
  type CoverageReport,
  compareCodeUnits,
  type IR_VERSION,
  type PlatformId,
  type SCHEMA_VERSION,
  stableStringify,
} from "@s2ac/core";
import type { FileKind, ProfileId } from "./profiles.ts";

/** Bumped on any breaking change to the manifest shape. */
export const MANIFEST_VERSION = 1;

export interface ManifestSource {
  id: string;
  platform: PlatformId;
  /** Config-relative path for file input, or the URL origin for API input. Never a credential. */
  input: { kind: "files"; path: string } | { kind: "api"; origin: string };
}

/** One output file. The manifest doesn't list itself. */
export interface ManifestFile {
  path: string;
  kind: FileKind;
  /** `<model>/<object>` for domain, entity and metric files. */
  id?: string;
  sha256: string;
  bytes: number;
  /** Rough: `ceil(bytes / 4)`. */
  est_tokens: number;
}

export interface Manifest {
  manifest_version: typeof MANIFEST_VERSION;
  tool: { name: string; version: string };
  profile: ProfileId;
  /** Versions of the canonical model and the metric IR the output was built with. */
  schema_version: typeof SCHEMA_VERSION;
  ir_version: typeof IR_VERSION;
  /** The `ir-spec.md` written with this context: its version and the section IDs it includes. */
  ir_spec: { version: string; sections: string[] };
  sources: ManifestSource[];
  /** Version of the dashboard prompt spec, when the output has dashboard prompts. */
  dashboard_prompt_spec?: string;
  /** One per source: counts and everything skipped, unmapped, blocked or pruned. */
  coverage: CoverageReport[];
  /** Every other file in the output, sorted by path. */
  files: ManifestFile[];
}

/**
 * Renders manifest.json. It must stay byte-identical for identical input (ADR-6), so it holds
 * no timestamps, absolute paths or machine-specific values; sources and coverage are sorted by
 * source ID, files by path.
 */
export function renderManifest(manifest: Manifest): string {
  const sources = [...manifest.sources].sort((a, b) => compareCodeUnits(a.id, b.id));
  const coverage = [...manifest.coverage].sort((a, b) => compareCodeUnits(a.source, b.source));
  const files = [...manifest.files].sort((a, b) => compareCodeUnits(a.path, b.path));
  return stableStringify({ ...manifest, sources, coverage, files });
}
