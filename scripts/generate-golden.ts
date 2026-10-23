/**
 * Rewrites the context builder's golden files (context-builder/test/golden/<case>/). A test fails
 * when they are stale.
 *
 * Usage: bun run gen:golden
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { GOLDEN_CASES, GOLDEN_DIR, renderCase } from "../context-builder/test/golden.ts";

await rm(GOLDEN_DIR, { recursive: true, force: true });
for (const name of Object.keys(GOLDEN_CASES)) {
  for (const [path, text] of renderCase(name)) await Bun.write(join(GOLDEN_DIR, name, path), text);
  console.log(`wrote ${join(GOLDEN_DIR, name)}`);
}
