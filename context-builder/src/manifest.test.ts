import { expect, test } from "bun:test";
import { coverageReport, IR_VERSION, SCHEMA_VERSION } from "@s2ac/core";
import { model } from "@s2ac/core/testing";
import { type Manifest, renderManifest } from "./manifest.ts";

const base: Manifest = {
  manifest_version: 1,
  tool: { name: "s2ac", version: "0.0.0" },
  profile: "default",
  schema_version: SCHEMA_VERSION,
  ir_version: IR_VERSION,
  ir_spec: { version: "2.0", sections: ["reading", "fields"] },
  sources: [
    { id: "zeta", platform: "metabase", input: { kind: "api", origin: "https://mb.example.com" } },
    { id: "alpha", platform: "power-bi", input: { kind: "files", path: "models/sales" } },
  ],
  coverage: [
    coverageReport(model("zeta", "metabase"), []),
    coverageReport(model("alpha", "power-bi"), []),
  ],
  files: [
    { path: "metrics/a/x.md", kind: "metric", id: "a/x", sha256: "00", bytes: 4, est_tokens: 1 },
    { path: "INDEX.md", kind: "index", sha256: "11", bytes: 8, est_tokens: 2 },
  ],
};

test("sorts sources and coverage by source ID, files by path, and is stable", () => {
  const out = renderManifest(base);
  const parsed = JSON.parse(out);
  expect(parsed.sources.map((s: { id: string }) => s.id)).toEqual(["alpha", "zeta"]);
  expect(parsed.coverage.map((c: { source: string }) => c.source)).toEqual(["alpha", "zeta"]);
  expect(parsed.files.map((f: { path: string }) => f.path)).toEqual(["INDEX.md", "metrics/a/x.md"]);
  expect(
    renderManifest({
      ...base,
      sources: [...base.sources].reverse(),
      coverage: [...base.coverage].reverse(),
    }),
  ).toBe(out);
});
