import { expect, test } from "bun:test";
import { fits, ingestChunks } from "./limits.ts";

// Counts from mem1's own `sectionProse` (backend 95c6cd87), taken on 2026-11-07.
test("counts chunks the way Supaboard's knowledge ingest cuts them", () => {
  const long =
    "# A\n\n" +
    "word ".repeat(3000) +
    "\n\n" +
    "x".repeat(9000) +
    "\n\nOne. Two! Three? " +
    "s. ".repeat(2000);
  expect(ingestChunks(long)).toBe(17);
  expect(ingestChunks("# A\n\ntext\n\n## B\n\n```\n# code\n```\n")).toBe(3);
  expect(ingestChunks("   \n\n")).toBe(0);
});

test("fits checks both bytes and chunks", () => {
  expect(fits("# A\n\n# B\n", { bytes: 100, chunks: 2 })).toBe(true);
  expect(fits("# A\n\n# B\n", { bytes: 100, chunks: 1 })).toBe(false);
  expect(fits("é".repeat(60), { bytes: 100, chunks: 5 })).toBe(false);
});
