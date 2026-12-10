/**
 * The contract every platform driver implements (ADR-1). `extract*` does I/O; `normalize*` is a
 * pure function of a JSON-serialisable `RawBundle`, so it can be tested offline against saved
 * samples.
 */
import { compareCodeUnits } from "./ids.ts";
import { type IrStatus, irStatus } from "./ir.ts";
import type { Presentation, SemanticModel } from "./model.ts";
import type { PlatformId } from "./platforms.ts";

/** A credential is only ever a reference to an environment variable, never a value. */
export interface CredentialRef {
  env: string;
}

export type SourceInput =
  | { kind: "files"; path: string }
  /** `apiVersion` (config `api_version`) pins the server's API version; Tableau only. */
  | { kind: "api"; url: string; apiVersion?: string };

export interface SourceConfig {
  /** Slug ID from the config; becomes `SemanticModel.id`. */
  id: string;
  platform: PlatformId;
  /** `path` is absolute. */
  input: SourceInput;
  credentials: Readonly<Record<string, CredentialRef>>;
}

/**
 * The driver's only door to the outside world. The CLI builds the real one with the shared kit's `createDriverContext`; tests pass
 * fakes. Secret values returned by `secret` must never be written to a model or report.
 */
export interface DriverContext {
  secret(ref: CredentialRef): string | undefined;
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  readFile(path: string): Promise<string>;
  /** The file's raw bytes, for packaged inputs such as zip archives (`.twbx`). */
  readBytes(path: string): Promise<Uint8Array>;
  /**
   * Optional progress line for the user (stderr). Never pass secrets, response bodies or
   * personal data.
   */
  log?(message: string): void;
  /** Files under `dir`, recursively, as `/`-separated paths relative to it, sorted. */
  listFiles(dir: string): Promise<string[]>;
}

export interface RawBundle<T = unknown> {
  platform: PlatformId;
  /** The source ID. */
  source: string;
  /** What `payload` holds, e.g. `pbip-tmdl`, `fabric-getdefinition`, `metabase-api`. */
  format: string;
  /** JSON-serialisable platform data. */
  payload: T;
  /** Problems found while extracting (permission gaps, partial results). */
  gaps: CoverageEntry[];
}

export interface NormalizeResult {
  model: SemanticModel;
  report: CoverageReport;
}

export interface PresentationResult {
  presentation: Presentation;
  entries: CoverageEntry[];
}

export interface PlatformDriver<Raw = unknown, RawPresentation = unknown> {
  readonly platform: PlatformId;
  extract(source: SourceConfig, ctx: DriverContext): Promise<RawBundle<Raw>>;
  /** Pure: no I/O, no clock, no randomness. */
  normalize(raw: RawBundle<Raw>): NormalizeResult;
  /** Optional (ADR-11): reports, pages and visuals. */
  extractPresentation?(
    source: SourceConfig,
    ctx: DriverContext,
  ): Promise<RawBundle<RawPresentation>>;
  /** Pure. Resolves the visuals' metrics and fields against the normalized model. */
  normalizePresentation?(raw: RawBundle<RawPresentation>, model: SemanticModel): PresentationResult;
}

// ── Coverage ────────────────────────────────────────────────────────────────────────────────

export const COVERAGE_KINDS = [
  "skipped",
  "unmapped",
  "partial",
  "permission",
  "blocker",
  "unsupported",
  "pruned",
  "note",
] as const;
export type CoverageKind = (typeof COVERAGE_KINDS)[number];

export interface CoverageEntry {
  /**
   * `skipped`: left out on purpose (noise). `unmapped`: not understood. `partial`: only partly
   * read. `permission`: hidden from us. `blocker`: stops a migration (ADR-10). `unsupported`: a
   * platform feature we don't handle. `pruned`: removed by the prune pass. `note`: informational.
   */
  kind: CoverageKind;
  level: "info" | "warning" | "error";
  /** Stable machine-readable code, e.g. `pbi.import_mode`. */
  code: string;
  object: { type: string; id?: string; name: string };
  message: string;
}

export interface CoverageCounts {
  datasets: number;
  fields: number;
  relationships: number;
  metrics: number;
  metrics_by_ir: Record<IrStatus, number>;
  metrics_with_native_query: number;
  verified_queries: number;
  roles: number;
  reports: number;
  visuals: number;
}

export interface CoverageReport {
  source: string;
  platform: PlatformId;
  counts: CoverageCounts;
  entries: CoverageEntry[];
}

/** Counts derived from the model, so drivers can't miscount. */
export function coverageCounts(model: SemanticModel): CoverageCounts {
  const byIr: Record<IrStatus, number> = { complete: 0, partial: 0, opaque: 0 };
  for (const metric of model.metrics) byIr[irStatus(metric.ir)]++;
  const reports = model.presentation?.reports ?? [];
  return {
    datasets: model.datasets.length,
    fields: model.datasets.reduce((n, d) => n + d.fields.length, 0),
    relationships: model.relationships.length,
    metrics: model.metrics.length,
    metrics_by_ir: byIr,
    metrics_with_native_query: model.metrics.filter((m) => m.native_query !== undefined).length,
    verified_queries: model.verified_queries.length,
    roles: model.security.roles.length,
    reports: reports.length,
    visuals: reports.reduce(
      (n, r) => n + r.pages.reduce((p, page) => p + page.visuals.length, 0),
      0,
    ),
  };
}

const LEVEL_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Errors first, then by kind, code, object type, object ID/name, and message. */
export function sortCoverage(entries: readonly CoverageEntry[]): CoverageEntry[] {
  return [...entries].sort(
    (a, b) =>
      LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
      compareCodeUnits(a.kind, b.kind) ||
      compareCodeUnits(a.code, b.code) ||
      compareCodeUnits(a.object.type, b.object.type) ||
      compareCodeUnits(a.object.id ?? "", b.object.id ?? "") ||
      compareCodeUnits(a.object.name, b.object.name) ||
      compareCodeUnits(a.message, b.message),
  );
}

/**
 * Builds a report whose counts match the model and whose entries are sorted. Free text is passed
 * through `redactUrls`, so an error message that quotes a request URL can't leak a token.
 */
export function coverageReport(model: SemanticModel, entries: CoverageEntry[]): CoverageReport {
  const clean = entries.map((e) => ({
    ...e,
    message: redactUrls(e.message),
    object: { ...e.object, name: redactUrls(e.object.name) },
  }));
  return {
    source: model.id,
    platform: model.platform,
    counts: coverageCounts(model),
    entries: sortCoverage(clean),
  };
}

/** Strips user info, query strings and fragments from every URL in `text`. */
export function redactUrls(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@]*@)?([^\s?#]*)(?:[?#]\S*)?/gi, "$1$2");
}
