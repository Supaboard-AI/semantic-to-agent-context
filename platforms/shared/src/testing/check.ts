/** Checks that `normalize` keeps its contract (docs/plans/platforms.md §7). */
import {
  coverageCounts,
  type NormalizeResult,
  type PlatformDriver,
  type PresentationResult,
  type RawBundle,
  type SemanticModel,
  type SourceConfig,
  sortCoverage,
  stableStringify,
  validateModel,
} from "@s2ac/core";
import type { FakeDriverContext } from "./context.ts";

export interface CheckOptions {
  /** Values that must not appear anywhere in the result. */
  secrets?: readonly string[];
}

export interface CheckResult<T> {
  /** Absent when the function threw. */
  result?: T;
  /** Empty when every check passed. */
  problems: string[];
}

/**
 * Runs `driver.normalize` on JSON copies of `raw` and returns every broken rule: serialisable
 * input, no mutation, determinism, purity, a valid model that matches the bundle, a report that
 * matches the model, and no secrets in the output.
 */
export function checkNormalize<Raw>(
  driver: PlatformDriver<Raw>,
  raw: RawBundle<Raw>,
  options: CheckOptions = {},
): CheckResult<NormalizeResult> {
  return checkPure(
    "normalize",
    raw,
    options,
    (copy) => driver.normalize(copy),
    (result, problems) => {
      checkModel(result.model, raw, driver, problems);
      const { report } = result;
      if (report.source !== raw.source || report.platform !== raw.platform) {
        problems.push(
          `report is for ${report.platform} "${report.source}", not the bundle's source`,
        );
      }
      if (stableStringify(report.counts) !== stableStringify(coverageCounts(result.model))) {
        problems.push("report counts don't match the model; build the report with coverageReport");
      }
      if (stableStringify(sortCoverage(report.entries)) !== stableStringify(report.entries)) {
        problems.push("report entries aren't sorted; use sortCoverage or coverageReport");
      }
    },
  );
}

/** Like `checkNormalize`, for `normalizePresentation`. */
export function checkPresentation<RawPres>(
  driver: PlatformDriver<unknown, RawPres>,
  raw: RawBundle<RawPres>,
  model: SemanticModel,
  options: CheckOptions = {},
): CheckResult<PresentationResult> {
  const normalizePresentation = driver.normalizePresentation;
  if (normalizePresentation === undefined) {
    return { problems: ["the driver has no normalizePresentation"] };
  }
  return checkPure(
    "normalizePresentation",
    raw,
    options,
    (copy) => normalizePresentation.call(driver, copy, model),
    (result, problems) => {
      const issues = validateModel({ ...model, presentation: result.presentation });
      for (const i of issues.filter((i) => i.severity === "error")) {
        problems.push(`invalid presentation: ${i.path}: ${i.message}`);
      }
    },
  );
}

export interface SampleResult {
  raw: RawBundle;
  normalized?: NormalizeResult;
  presentation?: PresentationResult;
  problems: string[];
}

/**
 * Runs `extract` (and `extractPresentation`, if the driver has it) against an offline context,
 * then checks both pure halves. Any secret the context handed out counts as a leak.
 */
export async function runSample(
  driver: PlatformDriver,
  source: SourceConfig,
  ctx: FakeDriverContext,
): Promise<SampleResult> {
  const secrets = Object.values(source.credentials)
    .map((ref) => ctx.secret(ref))
    .filter((v): v is string => v !== undefined);
  const raw = await driver.extract(source, ctx);
  const problems: string[] = [];
  if (raw.source !== source.id || raw.platform !== source.platform) {
    problems.push(`extract returned a bundle for ${raw.platform} "${raw.source}"`);
  }
  if (ctx.guard.leaks(safeStringify(raw)).length > 0)
    problems.push("extract: the bundle contains a secret");
  const checked = checkNormalize(driver, raw, { secrets });
  problems.push(...checked.problems);
  const out: SampleResult = { raw, problems };
  if (checked.result !== undefined) out.normalized = checked.result;
  if (driver.extractPresentation !== undefined && checked.result !== undefined) {
    const rawPres = await driver.extractPresentation(source, ctx);
    if (ctx.guard.leaks(safeStringify(rawPres)).length > 0) {
      problems.push("extractPresentation: the bundle contains a secret");
    }
    const pres = checkPresentation(driver, rawPres, checked.result.model, { secrets });
    problems.push(...pres.problems);
    if (pres.result !== undefined) out.presentation = pres.result;
  }
  return out;
}

function checkModel(
  model: SemanticModel,
  raw: RawBundle<unknown>,
  driver: { platform: string },
  problems: string[],
) {
  if (model.id !== raw.source)
    problems.push(`model id "${model.id}" isn't the source "${raw.source}"`);
  if (model.platform !== raw.platform || model.platform !== driver.platform) {
    problems.push(`model platform "${model.platform}" doesn't match the bundle and driver`);
  }
  for (const issue of validateModel(model).filter((i) => i.severity === "error")) {
    problems.push(`invalid model: ${issue.path}: ${issue.message}`);
  }
}

function checkPure<Raw, T>(
  name: string,
  raw: RawBundle<Raw>,
  options: CheckOptions,
  run: (copy: RawBundle<Raw>) => T,
  checkResult: (result: T, problems: string[]) => void,
): CheckResult<T> {
  const problems: string[] = [];
  let input: string;
  try {
    input = stableStringify(raw);
  } catch (error) {
    return { problems: [`the bundle isn't JSON-serialisable: ${message(error)}`] };
  }

  const outputs: string[] = [];
  let result: T | undefined;
  for (let i = 0; i < 2; i++) {
    const copy = JSON.parse(input) as RawBundle<Raw>;
    const trapped = trapImpurity(() => run(copy));
    for (const call of trapped.calls) problems.push(`${name} isn't pure: it called ${call}`);
    if ("error" in trapped) {
      if (trapped.calls.length === 0) problems.push(`${name} threw: ${message(trapped.error)}`);
      return { problems: dedupe(problems) };
    }
    if (isThenable(trapped.value)) {
      problems.push(`${name} returned a promise; it must be synchronous`);
      return { problems };
    }
    if (stableStringify(copy) !== input) problems.push(`${name} mutated its input`);
    try {
      outputs.push(stableStringify(trapped.value));
    } catch (error) {
      problems.push(`${name} returned a value that isn't JSON-serialisable: ${message(error)}`);
      return { problems: dedupe(problems) };
    }
    result ??= trapped.value;
  }
  if (outputs[0] !== outputs[1]) problems.push(`${name} isn't deterministic: two runs differ`);
  const text = outputs[0] ?? "";
  for (const secret of options.secrets ?? []) {
    if (secret !== "" && text.includes(secret)) problems.push(`${name} output contains a secret`);
  }
  if (result !== undefined) checkResult(result, problems);
  return { result: result as T, problems: dedupe(problems) };
}

type Trapped<T> = { calls: string[] } & ({ value: T } | { error: unknown });

class ImpurityError extends Error {}

/**
 * Runs `fn` with I/O, clock and randomness trapped. Best effort: `new Date()` and synchronous
 * file reads aren't caught, but the determinism check usually is.
 */
function trapImpurity<T>(fn: () => T): Trapped<T> {
  const calls: string[] = [];
  const trap = (name: string) => () => {
    calls.push(name);
    throw new ImpurityError(`${name} is not allowed in a pure function`);
  };
  const saved = {
    fetch: globalThis.fetch,
    now: Date.now,
    random: Math.random,
    uuid: crypto.randomUUID,
    values: crypto.getRandomValues,
  };
  globalThis.fetch = trap("fetch") as unknown as typeof fetch;
  Date.now = trap("Date.now") as typeof Date.now;
  Math.random = trap("Math.random") as typeof Math.random;
  crypto.randomUUID = trap("crypto.randomUUID") as typeof crypto.randomUUID;
  crypto.getRandomValues = trap("crypto.getRandomValues") as typeof crypto.getRandomValues;
  try {
    return { calls, value: fn() };
  } catch (error) {
    return { calls, error };
  } finally {
    globalThis.fetch = saved.fetch;
    Date.now = saved.now;
    Math.random = saved.random;
    crypto.randomUUID = saved.uuid;
    crypto.getRandomValues = saved.values;
  }
}

function isThenable(value: unknown): boolean {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
