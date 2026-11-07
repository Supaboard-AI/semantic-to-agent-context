/**
 * Output paths and relative links (docs/plans/context-builder.md §3). Paths are built from slug
 * IDs only, so they are stable and never need escaping; the model ID is in every per-object path.
 */
import { posix } from "node:path";

export const INDEX_PATH = "INDEX.md";
export const GLOSSARY_PATH = "glossary.md";
export const IR_SPEC_PATH = "ir-spec.md";
export const MANIFEST_PATH = "manifest.json";

/** `domains/<model>.md`, or `domains/<model>/<domain>.md` when a model is split into domains. */
export const domainPath = (model: string, domain?: string) =>
  domain === undefined ? `domains/${model}.md` : `domains/${model}/${domain}.md`;
export const entityPath = (model: string, dataset: string) => `entities/${model}/${dataset}.md`;
export const metricPath = (model: string, metric: string) => `metrics/${model}/${metric}.md`;
export const examplePath = (model: string, query: string) => `examples/${model}/${query}.md`;

/** A markdown link target from the file at `from` to the file at `to`, with an optional anchor. */
export function href(from: string, to: string, anchorId?: string): string {
  const rel = posix.relative(posix.dirname(from), to);
  return anchorId === undefined ? rel : `${rel}#${anchorId}`;
}

export function link(text: string, from: string, to: string, anchorId?: string): string {
  return `[${text}](${href(from, to, anchorId)})`;
}
