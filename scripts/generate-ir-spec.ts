/**
 * Writes the full IR spec to docs/reference/ir-spec.md. A test fails when it is stale.
 *
 * Usage: bun run gen:ir-spec
 */
import { join } from "node:path";
import { renderIrSpec } from "@s2ac/core";

const file = join(import.meta.dir, "../docs/reference/ir-spec.md");
await Bun.write(file, renderIrSpec("all"));
console.log(`wrote ${file}`);
