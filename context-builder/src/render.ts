/** `renderContext`: the built context → every output file (docs/plans/context-builder.md §2). */
import {
  type Context,
  type CoverageEntry,
  type CoverageReport,
  compareCodeUnits,
  IR_SPEC_VERSION,
  irSpecUsage,
  renderIrSpec,
  type SemanticModel,
  selectSections,
  sortCoverage,
} from "@s2ac/core";
import { byteLength, checkBudgets, estimateTokens } from "./budget.ts";
import {
  entityPath,
  examplePath,
  GLOSSARY_PATH,
  INDEX_PATH,
  IR_SPEC_PATH,
  MANIFEST_PATH,
  metricPath,
} from "./layout.ts";
import { type Manifest, type ManifestFile, renderManifest } from "./manifest.ts";
import type { FileKind, Profile } from "./profiles.ts";
import { ModelView } from "./templates/common.ts";
import { renderDomain } from "./templates/domain.ts";
import { renderEntity } from "./templates/entity.ts";
import { renderExample } from "./templates/example.ts";
import { renderGlossary } from "./templates/glossary.ts";
import { renderIndex } from "./templates/index.ts";
import { renderMetric } from "./templates/metric.ts";

export interface RenderInput {
  /** From core's `buildContext`. */
  context: Context;
  coverage: CoverageReport[];
  profile: Profile;
  /** What only the caller knows: tool, versions and sources. */
  manifest: Omit<Manifest, "profile" | "ir_spec" | "coverage" | "files">;
  /** Files rendered elsewhere (dashboard prompts), listed in the manifest like the rest. */
  extra?: Array<{ path: string; kind: FileKind; text: string }>;
}

/**
 * Renders every output file, `ir-spec.md` and `manifest.json` included, as path → text sorted by
 * path. Pure and deterministic (ADR-6); writes nothing. Throws `BudgetError` when any file is over
 * its profile budget.
 */
/**
 * Objects the markdown doesn't show yet (docs/plans/context-builder.md §12 step 5), so the gap is
 * visible in the manifest instead of silent. Security and presentation are left out on purpose:
 * they belong to plans 8 and 9.
 */
function notRendered(model: SemanticModel): CoverageEntry[] {
  const entry = (type: string, id: string, name: string): CoverageEntry => ({
    kind: "unsupported",
    level: "warning",
    code: "context.not_rendered",
    object: { type, id, name },
    message: "not rendered in the markdown context yet; agents won't see it",
  });
  return [
    ...model.calculation_groups.map((g) => entry("calculation_group", g.id, g.name)),
    ...model.parameters.map((p) => entry("parameter", p.id, p.name)),
  ];
}

export function renderContext(input: RenderInput): Map<string, string> {
  const { context, profile } = input;
  const views = context.models.map((m) => new ModelView(m));
  const files: Array<{ path: string; kind: FileKind; id?: string; text: string }> = [];

  for (const view of views) {
    const model = view.model.id;
    for (const domain of view.domains) {
      files.push({
        path: domain.path,
        kind: "domain",
        id: domain.id,
        text: renderDomain(view, domain),
      });
    }
    for (const d of view.datasets) {
      files.push({
        path: entityPath(model, d.id),
        kind: "entity",
        id: `${model}/${d.id}`,
        text: renderEntity(view, d),
      });
    }
    for (const m of view.metrics) {
      files.push({
        path: metricPath(model, m.id),
        kind: "metric",
        id: `${model}/${m.id}`,
        text: renderMetric(view, m),
      });
    }
    for (const q of view.examples) {
      files.push({
        path: examplePath(model, q.id),
        kind: "example",
        id: `${model}/${q.id}`,
        text: renderExample(view, q),
      });
    }
  }
  const glossary = renderGlossary(views, profile.glossaryTitle);
  if (glossary !== undefined) files.push({ path: GLOSSARY_PATH, kind: "glossary", text: glossary });
  files.push({
    path: INDEX_PATH,
    kind: "index",
    text: renderIndex(views, context, glossary !== undefined),
  });

  // Only the spec sections this context uses (ADR-8).
  const usage = irSpecUsage(context);
  files.push({ path: IR_SPEC_PATH, kind: "ir_spec", text: renderIrSpec(usage) });
  files.push(...(input.extra ?? []));

  const listed: ManifestFile[] = files.map(({ path, kind, id, text }) => {
    const bytes = byteLength(text);
    return {
      path,
      kind,
      ...(id === undefined ? {} : { id }),
      sha256: new Bun.CryptoHasher("sha256").update(text).digest("hex"),
      bytes,
      est_tokens: estimateTokens(bytes),
    };
  });
  checkBudgets(listed, profile);

  const manifest = renderManifest({
    ...input.manifest,
    profile: profile.id,
    ir_spec: { version: IR_SPEC_VERSION, sections: selectSections(usage).map((s) => s.id) },
    coverage: input.coverage.map((report) => {
      const model = context.models.find((m) => m.id === report.source);
      const extra = model === undefined ? [] : notRendered(model);
      return extra.length === 0
        ? report
        : { ...report, entries: sortCoverage([...report.entries, ...extra]) };
    }),
    files: listed,
  });
  const out = new Map(files.map((f) => [f.path, f.text]));
  out.set(MANIFEST_PATH, manifest);
  return new Map([...out].sort(([a], [b]) => compareCodeUnits(a, b)));
}
