/** `examples/<model>/<id>.md`: one worked example, a verified question and its query (§7). */
import type { VerifiedQuery } from "@s2ac/core";
import { examplePath } from "../layout.ts";
import { anchor, cell } from "../md.ts";
import { type ModelView, nativeQueryBlock } from "./common.ts";

export function renderExample(view: ModelView, q: VerifiedQuery): string {
  const path = examplePath(view.model.id, q.id);
  const uses = view.exampleUses(path, q);
  const parts = [
    anchor(q.id),
    `# Example: ${cell(q.question)}`,
    [`- Domain: ${view.domainLink(path, q)}`, ...(uses ? [`- Uses: ${uses}`] : [])].join("\n"),
  ];
  if (q.native_query) parts.push(nativeQueryBlock(view, q.native_query, "Query"));
  return `${parts.join("\n\n")}\n`;
}
