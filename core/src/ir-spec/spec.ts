/**
 * The IR spec shipped as `ir-spec.md` (ADR-8, docs/plans/ir-spec.md). Prose comes from spec.md,
 * translation tables from tables.ts; a build gets only the sections it uses.
 */
import {
  AGGREGATIONS,
  type Aggregation,
  IR_CONTEXT_MODIFIERS,
  IR_METRIC_OPS,
  IR_PREDICATE_OPS,
  IR_ROW_OPS,
  IR_TIME_TRANSFORMS,
  IR_VERSION,
  NULL_SEMANTICS,
  SCALAR_FUNCTIONS,
  type ScalarFunction,
  visitIr,
} from "../ir.ts";
import type { Context } from "../passes/merge.ts";
import specSource from "./spec.md" with { type: "text" };
import { AGGREGATION_TABLE, FUNCTION_TABLE, type TranslationRow } from "./tables.ts";

/** `<IR_VERSION>.<text revision>`: the revision changes when wording improves, not meaning. */
export const IR_SPEC_VERSION = `${IR_VERSION}.0`;

const ALL_OPS = [
  ...new Set<string>([
    ...IR_METRIC_OPS,
    ...IR_ROW_OPS,
    ...IR_PREDICATE_OPS,
    ...IR_CONTEXT_MODIFIERS,
  ]),
].sort();

/** One IR construct: an op, aggregation, function, time transform or null semantics. */
export type SpecKey = string;

/** Every construct the spec must cover, built from the runtime op lists. */
export const ALL_SPEC_KEYS: readonly SpecKey[] = [
  ...ALL_OPS.map((op) => `op:${op}`),
  ...AGGREGATIONS.map((a) => `agg:${a}`),
  ...SCALAR_FUNCTIONS.map((f) => `fn:${f}`),
  ...IR_TIME_TRANSFORMS.map((t) => `transform:${t}`),
  ...NULL_SEMANTICS.map((n) => `null:${n}`),
];

export interface SpecSection {
  /** Anchor ID. */
  id: string;
  title: string;
  /** Spec keys this section explains; `always` sections are in every build. */
  covers: readonly SpecKey[] | "always";
  /** Markdown, starting with the `##` heading. */
  body: string;
}

const MARKER = /^<!-- section id="([a-z0-9-]+)" covers="([^"]*)" -->$/gm;

/** Splits spec.md into sections. Throws on unknown keys: that is a bug in the spec source. */
export function parseSpec(source: string): SpecSection[] {
  const markers = [...source.matchAll(MARKER)];
  return markers.map((m, i) => {
    const [line, id = "", coversText = ""] = m;
    const start = (m.index ?? 0) + line.length;
    const end = markers[i + 1]?.index ?? source.length;
    const body = source.slice(start, end).trim();
    const title = /^## (.+)$/m.exec(body)?.[1];
    if (title === undefined) throw new Error(`ir-spec section "${id}" has no ## heading`);
    return { id, title, covers: parseCovers(id, coversText), body };
  });
}

function parseCovers(id: string, text: string): readonly SpecKey[] | "always" {
  if (text.trim() === "always") return "always";
  return text
    .trim()
    .split(/\s+/)
    .flatMap((token) => {
      if (token.endsWith(":*")) {
        const prefix = token.slice(0, -1);
        const keys = ALL_SPEC_KEYS.filter((k) => k.startsWith(prefix));
        if (keys.length === 0)
          throw new Error(`ir-spec section "${id}": unknown wildcard ${token}`);
        return keys;
      }
      if (!ALL_SPEC_KEYS.includes(token))
        throw new Error(`ir-spec section "${id}": unknown key ${token}`);
      return [token];
    });
}

export const IR_SPEC_SECTIONS: readonly SpecSection[] = parseSpec(specSource);

/** Adds the spec keys one IR tree (or list of trees) uses to `used`, and returns it. */
export function irTreeSpecKeys(root: unknown, used = new Set<SpecKey>()): Set<SpecKey> {
  visitIr(root, (node) => {
    used.add(`op:${node.op}`);
    if (node.op === "aggregate" || node.op === "iterate") used.add(`agg:${node.agg}`);
    if (node.op === "function") used.add(`fn:${node.name}`);
    if (node.op === "time") used.add(`transform:${node.transform.kind}`);
  });
  return used;
}

/** Every spec key the IR trees in a built context use. */
export function irSpecUsage(context: Context): Set<SpecKey> {
  const used = new Set<SpecKey>();
  const walk = (root: unknown) => irTreeSpecKeys(root, used);
  for (const model of context.models) {
    for (const metric of model.metrics) {
      used.add(`null:${metric.null_semantics}`);
      walk(metric.ir);
    }
    for (const dataset of model.datasets) for (const field of dataset.fields) walk(field.ir);
    for (const group of model.calculation_groups) for (const item of group.items) walk(item.ir);
    for (const filter of model.named_filters) walk(filter.predicate);
    for (const role of model.security.roles) for (const f of role.row_filters) walk(f.predicate);
    for (const report of model.presentation?.reports ?? []) {
      walk(report.filters);
      for (const page of report.pages) {
        walk(page.filters);
        for (const slicer of page.slicers) walk(slicer.default);
        for (const visual of page.visuals) {
          walk(visual.filters);
          for (const measure of visual.measures) if ("ir" in measure) walk(measure.ir);
        }
      }
    }
  }
  return used;
}

/** The sections a build needs, in spec order. */
export function selectSections(usage: ReadonlySet<SpecKey> | "all"): SpecSection[] {
  return IR_SPEC_SECTIONS.filter(
    (s) => usage === "all" || s.covers === "always" || s.covers.some((k) => usage.has(k)),
  );
}

/** Renders `ir-spec.md`. Deterministic: same usage, same bytes. */
export function renderIrSpec(usage: ReadonlySet<SpecKey> | "all"): string {
  const sections = selectSections(usage);
  const used = (key: SpecKey) => usage === "all" || usage.has(key);
  const scope =
    usage === "all"
      ? "It covers every construct of the metric IR."
      : "It covers only the constructs this context uses.";
  const lines = [
    "# IR spec",
    "",
    `Version ${IR_SPEC_VERSION} (metric IR version ${IR_VERSION}). This file defines the metric IR: what each construct means, and how to translate it to SQL or MongoDB. ${scope}`,
    "",
    "## Contents",
    "",
    ...sections.map((s) => `- [${s.title}](#${s.id})`),
    "",
  ];
  for (const s of sections) {
    const body = s.body
      .replace(/```json ir:[a-z-]+/g, "```json")
      .replace("{{aggregations}}", () =>
        table(
          "Aggregation",
          AGGREGATIONS.filter((a) => used(`agg:${a}`)).map((a: Aggregation) => [
            a,
            AGGREGATION_TABLE[a],
          ]),
        ),
      )
      .replace("{{functions}}", () =>
        table(
          "Function",
          SCALAR_FUNCTIONS.filter((f) => used(`fn:${f}`)).map((f: ScalarFunction) => [
            f,
            FUNCTION_TABLE[f],
          ]),
        ),
      );
    lines.push(`<a id="${s.id}"></a>`, "", body, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function table(head: string, rows: Array<[string, TranslationRow]>): string {
  const cell = (text: string) => text.replaceAll("|", "\\|");
  return [
    `| ${head} | Meaning | SQL | MongoDB | Note |`,
    "|---|---|---|---|---|",
    ...rows.map(
      ([name, r]) =>
        `| \`${name}\` | ${cell(r.meaning)} | ${cell(r.sql)} | ${cell(r.mongodb)} | ${cell(r.note ?? "")} |`,
    ),
  ].join("\n");
}
