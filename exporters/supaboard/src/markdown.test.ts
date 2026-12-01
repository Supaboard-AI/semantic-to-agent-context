import { expect, test } from "bun:test";
import { join } from "node:path";
import { PROFILES, renderContext } from "@s2ac/context-builder";
import { buildContext, coverageReport, IR_VERSION } from "@s2ac/core";
import { metabaseSampleModel } from "@s2ac/core/testing";
import { golden } from "@s2ac/platforms-shared/testing";
import { fits, ingestChunks } from "./limits.ts";
import { MARKDOWN_FILE, renderMarkdown } from "./markdown.ts";

function sampleFiles() {
  const model = metabaseSampleModel();
  const { context, coverage } = buildContext([{ model, report: coverageReport(model, []) }]);
  return renderContext({
    context,
    coverage,
    profile: PROFILES.supaboard,
    manifest: {
      manifest_version: 1,
      tool: { name: "s2ac", version: "0.0.0-test" },
      schema_version: 1,
      ir_version: IR_VERSION,
      sources: [],
    },
  });
}

test("the Metabase sample becomes one markdown file (golden)", async () => {
  const files = sampleFiles();
  const out = renderMarkdown(files, "Business context: Sample Database");
  expect([...out.keys()]).toEqual([MARKDOWN_FILE]);
  const text = out.get(MARKDOWN_FILE) ?? "";
  expect(ingestChunks(text)).toBe(58); // what mem1's own chunker gave on 2026-11-07
  expect(text).toBe(
    await golden(join(import.meta.dir, "../test/metabase-sample.context.md"), text),
  );

  // Every file of the tree is in it, once, in reading order.
  const markers = [...text.matchAll(/<!-- file: (.+) -->/g)].map((m) => m[1]);
  expect(new Set(markers)).toEqual(new Set([...files.keys()].filter((p) => p !== "manifest.json")));
  expect(markers[0]).toBe("INDEX.md");
  expect(markers.at(-1)).toBe("ir-spec.md");
  // Only the document title and the part titles are top-level headings, and no links are left.
  const top = text.split("\n").filter((l) => /^# /.test(l));
  expect(top).toEqual([
    "# Business context: Sample Database",
    "# Overview",
    "# Domains",
    "# Metrics",
    "# Tables",
    "# Worked examples",
    "# How to read the metric IR",
  ]);
  expect(text).not.toMatch(/\]\([^)]*\.md/);
});

test("headings inside code fences are left alone", () => {
  const files = new Map([
    ["manifest.json", JSON.stringify({ files: [{ path: "x.md", kind: "metric" }] })],
    ["x.md", "# X\n\n```python\n# a comment\n```\n\n## Y\n````\n```\n# still code\n````\n"],
  ]);
  expect(renderMarkdown(files, "T").get(MARKDOWN_FILE)).toContain(
    "## X\n\n```python\n# a comment\n```\n\n### Y\n````\n```\n# still code\n````",
  );
});

test("the known-gaps part follows the overview", () => {
  const text =
    renderMarkdown(sampleFiles(), "T", {
      gaps: "Intro.\n\n# Sample (`sample`)\n\nNot migrated:\n- x",
    }).get(MARKDOWN_FILE) ?? "";
  const top = text.split("\n").filter((l) => /^# /.test(l));
  expect(top.slice(0, 4)).toEqual(["# T", "# Overview", "# Known gaps", "# Domains"]);
  expect(text).toContain(
    "# Known gaps\n\n<!-- file: (generated) known gaps -->\n\nIntro.\n\n## Sample (`sample`)",
  );
});

test("too big for one knowledge file: one file per topic, mapped by INDEX.md", () => {
  const files = sampleFiles();
  const limits = { bytes: 1_000_000, chunks: 15 };
  const out = renderMarkdown(files, "T", { limits });
  expect(out.has(MARKDOWN_FILE)).toBe(false);
  const index = out.get("supaboard-context/INDEX.md") ?? "";
  const names = [...out.keys()].filter((k) => !k.endsWith("/INDEX.md"));
  for (const name of names)
    expect(index).toContain(`## \`${name.slice("supaboard-context/".length)}\``);
  // Every tree file is in exactly one output file, and every file fits.
  const markers = names.flatMap((n) =>
    [...(out.get(n) ?? "").matchAll(/<!-- file: (.+) -->/g)].map((m) => m[1]),
  );
  expect(markers.sort()).toEqual([...files.keys()].filter((p) => p !== "manifest.json").sort());
  for (const text of out.values()) expect(fits(text, limits)).toBe(true);
  // The metrics part alone is over 15 chunks, so it is split.
  expect(names).toContain("supaboard-context/metrics-1.md");
  expect(names).toContain("supaboard-context/metrics-2.md");
  expect(names).toContain("supaboard-context/overview.md");
});

test("a single section over the limit stops the build", () => {
  expect(() => renderMarkdown(sampleFiles(), "T", { limits: { bytes: 500, chunks: 500 } })).toThrow(
    "alone is over Supaboard's knowledge-file limit",
  );
});

test("the security part follows the known gaps", () => {
  const text =
    renderMarkdown(sampleFiles(), "T", { gaps: "Gaps.", security: "Roles." }).get(MARKDOWN_FILE) ??
    "";
  expect(
    text
      .split("\n")
      .filter((l) => /^# /.test(l))
      .slice(0, 4),
  ).toEqual(["# T", "# Overview", "# Known gaps", "# Security"]);
  expect(text).toContain("# Security\n\n<!-- file: (generated) security -->\n\nRoles.");
});
