import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  MANIFEST_VERSION,
  type ManifestSource,
  PROFILES,
  renderContext,
} from "@s2ac/context-builder";
import {
  buildContext,
  IR_VERSION,
  type NormalizeResult,
  SCHEMA_VERSION,
  type SourceConfig,
} from "@s2ac/core";
import {
  DASHBOARD_PROMPT_SPEC,
  ingestChunks,
  knownGaps,
  MARKDOWN_DIR,
  MARKDOWN_FILE,
  renderDashboardPrompts,
  renderMarkdown,
  securityReport,
} from "@s2ac/exporter-supaboard";
import { createDriverContext, type KitDriverContext } from "@s2ac/platforms-shared";
import { CONFIG_FILENAMES, type Config, findConfigFile, loadConfig } from "../config.ts";
import { DRIVERS, type DriverRegistry } from "../drivers.ts";
import { EXIT, type Io, TOOL_NAME, TOOL_VERSION } from "../runtime.ts";

export interface BuildOptions {
  config: string | undefined;
  out: string | undefined;
  /** Overrides for tests. */
  drivers?: DriverRegistry;
  driverContext?: KitDriverContext;
  /** Log every HTTP request too. */
  verbose?: boolean;
}

export async function build(options: BuildOptions, io: Io): Promise<number> {
  const file = findConfigFile(io.cwd, options.config);
  if (file === undefined) {
    io.err(`no config file found in ${io.cwd} (looked for ${CONFIG_FILENAMES.join(", ")})`);
    return EXIT.failure;
  }
  const config = await loadConfig(file);
  const log = io.log ?? (() => {});
  log(
    `config ${displayPath(io.cwd, file)}: ${config.sources.length} source(s), profile ${config.output.profile}`,
  );
  const outDir = options.out === undefined ? config.output.dir : resolve(io.cwd, options.out);

  const drivers = options.drivers ?? DRIVERS;
  const missing = config.sources.filter((s) => !drivers.has(s.platform));
  if (missing.length > 0) {
    for (const s of missing) {
      io.err(`source "${s.id}": no driver for platform "${s.platform}" yet`);
    }
    return EXIT.failure;
  }
  if (config.sources.length === 0)
    io.err("warning: no sources configured; writing an empty context");

  const ctx =
    options.driverContext ?? createDriverContext({ log, verbose: options.verbose ?? false });
  const results: NormalizeResult[] = [];
  // Sources run one at a time so logs and failures are reproducible.
  for (const source of config.sources) {
    const where = source.input.kind === "api" ? new URL(source.input.url).origin : "files";
    log(`source "${source.id}" (${source.platform}, ${where}): extracting`);
    const start = performance.now();
    // Driver progress lines carry the source ID.
    const sourceCtx = { ...ctx, log: (line: string) => log(`  ${source.id}: ${line.trimStart()}`) };
    const result = await runDriver(drivers, source, sourceCtx);
    const { model } = result;
    log(
      `source "${source.id}": ${model.datasets.length} dataset(s), ${model.metrics.length} metric(s), ${model.verified_queries.length} verified quer(ies) in ${seconds(start)}`,
    );
    results.push(result);
  }
  const { context, coverage, warnings } = buildContext(results);
  for (const w of warnings) io.err(`warning: source "${w.source}": ${w.path}: ${w.message}`);
  for (const report of coverage) {
    if (report.entries.length === 0) continue;
    const byKind = new Map<string, number>();
    for (const e of report.entries) byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + 1);
    const kinds = [...byKind].map(([kind, n]) => `${n} ${kind}`).join(", ");
    log(`coverage "${report.source}": ${kinds} (details in manifest.json)`);
  }

  // Dashboard prompts (ADR-11): one per BI report, for the Supaboard hand-off only.
  const supaboard = config.output.profile === "supaboard";
  const prompts = supaboard
    ? context.models.flatMap((model) => [
        ...renderDashboardPrompts(model, coverage.find((r) => r.source === model.id)?.entries),
      ])
    : [];
  if (prompts.length > 0) log(`${prompts.length} dashboard prompt(s)`);
  // Throws on a budget overrun before anything is written.
  const files = renderContext({
    context,
    coverage,
    profile: PROFILES[config.output.profile],
    manifest: {
      manifest_version: MANIFEST_VERSION,
      tool: { name: TOOL_NAME, version: TOOL_VERSION },
      schema_version: SCHEMA_VERSION,
      ir_version: IR_VERSION,
      sources: config.sources.map((s) => manifestSource(s, config)),
      ...(prompts.length > 0 ? { dashboard_prompt_spec: DASHBOARD_PROMPT_SPEC } : {}),
    },
    extra: prompts.map(([path, text]) => ({ path, kind: "dashboard_prompt" as const, text })),
  });
  if (supaboard) {
    // The hand-off: the whole tree as one markdown file (a folder of them if Supaboard wouldn't
    // ingest one), given to Supaboard as is.
    const handoff = renderMarkdown(
      files,
      `Business context: ${context.models.map((m) => m.name).join(", ")}`,
      { gaps: knownGaps(context.models, coverage), security: securityReport(context.models) },
    );
    for (const [name, text] of handoff) {
      files.set(name, text);
      log(
        `${name}: ${(Buffer.byteLength(text) / 1024).toFixed(1)} KB, ${ingestChunks(text)} chunk(s)`,
      );
    }
  }
  const bytes = [...files.values()].reduce((n, text) => n + Buffer.byteLength(text), 0);
  log(
    `rendered ${files.size} file(s), ${(bytes / 1024).toFixed(1)} KB (profile ${config.output.profile})`,
  );
  // Every file is checked before any is written, so a leak leaves no partial output.
  for (const [name, text] of files) ctx.guard.assertClean(text, name);
  await mkdir(outDir, { recursive: true });
  if (supaboard) {
    // The one-file and folder forms never sit side by side: drop whichever a past build left.
    await rm(join(outDir, MARKDOWN_FILE), { force: true });
    await rm(join(outDir, MARKDOWN_DIR), { recursive: true, force: true });
  }
  for (const [name, text] of files) {
    await mkdir(join(outDir, dirname(name)), { recursive: true });
    await Bun.write(join(outDir, name), text);
  }
  const metrics = context.models.reduce((n, m) => n + m.metrics.length, 0);
  io.out(
    `wrote ${displayPath(io.cwd, outDir)} (${context.models.length} source(s), ${metrics} metric(s))`,
  );
  return EXIT.ok;
}

/**
 * Extracts and normalizes one source. Extraction gaps join the coverage report here, so
 * `normalize` doesn't have to copy them.
 */
async function runDriver(
  drivers: DriverRegistry,
  source: SourceConfig,
  ctx: KitDriverContext,
): Promise<NormalizeResult> {
  const driver = drivers.get(source.platform);
  if (driver === undefined) throw new Error(`no driver for platform "${source.platform}"`);
  const raw = await driver.extract(source, ctx);
  const { model, report } = driver.normalize(raw);
  if (model.id !== source.id || model.platform !== source.platform) {
    throw new Error(
      `source "${source.id}": the ${source.platform} driver returned model "${model.id}" (${model.platform})`,
    );
  }
  const entries = [...raw.gaps, ...report.entries];
  if (driver.extractPresentation === undefined || driver.normalizePresentation === undefined) {
    return { model, report: { ...report, entries } };
  }
  const rawPresentation = await driver.extractPresentation(source, ctx);
  const { presentation, entries: presentationEntries } = driver.normalizePresentation(
    rawPresentation,
    model,
  );
  return {
    model: { ...model, presentation },
    report: { ...report, entries: [...entries, ...rawPresentation.gaps, ...presentationEntries] },
  };
}

function seconds(start: number): string {
  return `${((performance.now() - start) / 1000).toFixed(1)} s`;
}

/** Shows paths under the working directory relative to it, and anything else as absolute. */
function displayPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return rel === "" ? "." : rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

function manifestSource(source: Config["sources"][number], config: Config): ManifestSource {
  const input: ManifestSource["input"] =
    source.input.kind === "files"
      ? { kind: "files", path: manifestPath(config.configDir, source.input.path) }
      : { kind: "api", origin: new URL(source.input.url).origin };
  return { id: source.id, platform: source.platform, input };
}

/**
 * The config-relative path. A path outside the config's directory would expose the local
 * directory layout (often a user name), so only its last segment is recorded.
 */
export function manifestPath(configDir: string, path: string): string {
  const rel = relative(configDir, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return `(outside)/${basename(path)}`;
  return rel.split(sep).join("/");
}
