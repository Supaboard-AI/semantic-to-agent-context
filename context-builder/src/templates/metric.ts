/** `metrics/<model>/<metric>.md`: one metric, self-contained (docs/plans/context-builder.md §5). */
import {
  collectIrRefs,
  irStatus,
  irTreeSpecKeys,
  type Metric,
  type OpaqueNode,
  selectSections,
  visitIr,
} from "@s2ac/core";
import { IR_SPEC_PATH, link, metricPath } from "../layout.ts";
import { anchor, compactJson, FENCE_LANG, fence } from "../md.ts";
import { type ModelView, nativeQueryBlock } from "./common.ts";

export function renderMetric(view: ModelView, metric: Metric): string {
  const path = metricPath(view.model.id, metric.id);
  const home = metric.dataset === undefined ? undefined : view.dataset(metric.dataset);
  const base = metric.variant_of === undefined ? undefined : view.metric(metric.variant_of);
  const refs = collectIrRefs(metric.ir);
  const uses = [...refs.metrics].sort().flatMap((id) => {
    const m = view.metric(id);
    return m ? [view.metricLink(path, m, m.name)] : [];
  });
  const metricLink = (id: string, text: string) => {
    const m = view.metric(id);
    return m ? view.metricLink(path, m, text) : text;
  };

  const certification =
    metric.certification?.status === "none" ? undefined : metric.certification?.status;
  const usage = usageText(metric);
  const examples = view.examples
    .filter((q) => q.metrics.includes(metric.id))
    .map((q) => view.exampleLink(path, q));
  const facts = [
    `- Domain: ${view.domainLink(path, metric)}${home ? ` · defined on ${view.entityLink(path, home)}` : ""}`,
    ...(metric.datatype || metric.format
      ? [`- Type: ${[metric.datatype, metric.format].filter(Boolean).join(" · ")}`]
      : []),
    ...(certification ? [`- Status: ${certification}`] : []),
    ...(usage ? [`- Usage: ${usage}`] : []),
    ...(metric.ai_context?.synonyms.length
      ? [`- Synonyms: ${metric.ai_context.synonyms.join(", ")}`]
      : []),
    ...(base
      ? [`- Variant of: ${metricLink(base.id, base.name)} (${variantKind(base, metric)})`]
      : []),
    ...(metric.variants.length > 0
      ? [`- Variants: ${metric.variants.map((v) => `${metricLink(v.metric, v.kind)}`).join(" · ")}`]
      : []),
    ...(uses.length > 0 ? [`- Uses: ${uses.join(", ")}`] : []),
    ...(examples.length > 0 ? [`- Examples: ${examples.join(", ")}`] : []),
    ...(metric.hidden ? [`- Hidden in ${view.platform}.`] : []),
  ];

  const parts = [
    anchor(metric.id),
    `# Metric: ${metric.name} (\`${metric.id}\`)`,
    metric.definition_en ?? metric.description ?? "",
    facts.join("\n"),
    irSection(view, metric, path),
  ].filter((p) => p !== "");

  if (metric.native_query !== undefined) {
    parts.push(nativeQueryBlock(view, metric.native_query, "Source query"));
  }
  for (const e of metric.expressions) {
    // A native SQL metric's expression is its query; don't print it twice.
    if (e.expression === metric.native_query?.text) continue;
    parts.push(
      `## Original expression (${e.dialect})\n\n${fence(FENCE_LANG[e.dialect] ?? "", e.expression)}`,
    );
  }
  return `${parts.join("\n\n")}\n`;
}

function usageText(metric: Metric): string | undefined {
  const u = metric.usage;
  const counts = [
    ...(u?.views !== undefined ? [`${u.views} views`] : []),
    ...(u?.queries !== undefined ? [`${u.queries} queries`] : []),
  ].join(", ");
  if (counts === "") return undefined;
  return u?.period_days !== undefined ? `${counts} in ${u.period_days} days` : counts;
}

function variantKind(base: Metric, metric: Metric): string {
  return base.variants.find((v) => v.metric === metric.id)?.kind ?? "variant";
}

const OPAQUE_RULE =
  "Reuse the source query if there is one, else the original expression, else say this metric can't be answered reliably. Never guess the missing logic.";

function irSection(view: ModelView, metric: Metric, path: string): string {
  const status = irStatus(metric.ir);
  const spec = (id: string, text: string) => link(text, path, IR_SPEC_PATH, id);
  if (status === "opaque") {
    const reason = (metric.ir as OpaqueNode).reason;
    return `## IR\n\nNo IR (${spec("opaque", "opaque")}): ${reason}. ${OPAQUE_RULE}`;
  }

  const keys = irTreeSpecKeys(metric.ir);
  // SQL null rules are the default and read with every metric; only DAX's are worth a link.
  if (metric.null_semantics !== "sql") keys.add(`null:${metric.null_semantics}`);
  const sections = selectSections(keys)
    .filter((s) => s.covers !== "always")
    .map((s) => spec(s.id, s.title));
  const fields = [...collectIrRefs(metric.ir).fields].sort();
  const lines = [
    "## IR",
    fence("json", compactJson(metric.ir)),
    `Read with ${spec("reading", "ir-spec.md")}: ${sections.join(", ")}.`,
  ];
  if (status === "partial") {
    const reasons: string[] = [];
    visitIr(metric.ir, (node) => {
      if (node.op === "opaque") reasons.push(node.reason);
    });
    lines.push(`Part of this IR is opaque: ${reasons.join("; ")}. ${OPAQUE_RULE}`);
  }
  if (fields.length > 0) {
    lines.push(
      ["Field bindings:", ...fields.map((f) => `- \`${f}\` → ${view.fieldBindingText(f)}`)].join(
        "\n",
      ),
    );
  }
  return lines.join("\n\n");
}
