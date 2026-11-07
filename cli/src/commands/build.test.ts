import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  coverageReport,
  type PlatformDriver,
  type SemanticModel,
  stableStringify,
} from "@s2ac/core";
import { ir, metric, salesModel } from "@s2ac/core/testing";
import { createDriverContext } from "@s2ac/platforms-shared";
import { fixtureContext, loadResponses } from "@s2ac/platforms-shared/testing";
import { EXIT } from "../runtime.ts";
import { build, manifestPath } from "./build.ts";

/** Reads `model.json` from the source folder; checks it got its API token. */
const fakeDriver: PlatformDriver<{ model: SemanticModel }> = {
  platform: "power-bi",
  async extract(source, ctx) {
    if (source.input.kind !== "files") throw new Error("files only");
    const files = await ctx.listFiles(source.input.path);
    const token = ctx.secret(source.credentials["token"] ?? { env: "MISSING" });
    return {
      platform: "power-bi",
      source: source.id,
      format: "fake-json",
      payload: { model: JSON.parse(await ctx.readFile(join(source.input.path, files[0] ?? ""))) },
      gaps:
        token === undefined
          ? []
          : [
              {
                kind: "permission",
                level: "warning",
                code: "fake.no_admin",
                object: { type: "workspace", name: "Sales" },
                message: "the token can't read admin metadata",
              },
            ],
    };
  },
  normalize(raw) {
    const model = { ...raw.payload.model, id: raw.source };
    return { model, report: coverageReport(model, []) };
  },
};

async function project(model: SemanticModel) {
  const dir = await mkdtemp(join(tmpdir(), "s2ac-build-"));
  await mkdir(join(dir, "pbip"));
  await writeFile(join(dir, "pbip", "model.json"), stableStringify(model));
  await writeFile(
    join(dir, "s2ac.config.yaml"),
    "version: 1\nsources:\n  - id: sales\n    platform: power-bi\n    path: pbip\n    credentials:\n      token: { env: FAKE_TOKEN }\n",
  );
  return dir;
}

async function run(dir: string, driver: PlatformDriver = fakeDriver as PlatformDriver) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await build(
    {
      config: undefined,
      out: undefined,
      drivers: new Map([["power-bi", driver]]),
      driverContext: createDriverContext({ env: { FAKE_TOKEN: "s3cret-value" } }),
    },
    { cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l) },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("build with a driver", () => {
  test("runs extract, normalize and the core pipeline into manifest coverage", async () => {
    const dir = await project(salesModel());
    const result = await run(dir);
    expect(result).toEqual({
      code: EXIT.ok,
      out: "wrote context (1 source(s), 16 metric(s))",
      err: "",
    });

    const text = await Bun.file(join(dir, "context", "manifest.json")).text();
    expect(text).not.toContain("s3cret-value");
    const manifest = JSON.parse(text);
    expect(manifest.sources).toEqual([
      { id: "sales", platform: "power-bi", input: { kind: "files", path: "pbip" } },
    ]);
    expect(manifest.coverage).toHaveLength(1);
    expect(manifest.ir_spec.sections).toContain("time-shift");
    expect(manifest.ir_spec.sections).not.toContain("at-grain");
    expect(
      await Bun.file(join(dir, "context", "metrics", "sales", "sales_amount.md")).exists(),
    ).toBe(true);
    expect(manifest.files.map((f: { path: string }) => f.path)).toContain("INDEX.md");
    const spec = await Bun.file(join(dir, "context", "ir-spec.md")).text();
    expect(spec).toContain('<a id="time-shift"></a>');
    expect(spec).not.toContain('<a id="at-grain"></a>');
    expect(manifest.coverage[0].counts.metrics_by_ir).toEqual({
      complete: 15,
      partial: 0,
      opaque: 1,
    });
    // The Sales model's calculation group isn't rendered yet, and the manifest says so.
    expect(manifest.coverage[0].entries.map((e: { code: string }) => e.code)).toEqual([
      "fake.no_admin",
      "context.not_rendered",
    ]);

    // byte-identical on a second run
    await run(dir);
    expect(await Bun.file(join(dir, "context", "manifest.json")).text()).toBe(text);
  });

  test("an invalid model from a driver fails the build with the validation issues", async () => {
    const model = salesModel();
    model.metrics.push(metric("broken", "Broken", ir.ref("ghost")));
    const dir = await project(model);
    await expect(run(dir)).rejects.toThrow('unknown metric "ghost"');
  });
});

test("a file over its budget fails the build before anything is written", async () => {
  const model = salesModel();
  model.metrics.push(metric("long", "Long", ir.ref("margin"), { description: "x".repeat(5000) }));
  const dir = await project(model);
  await expect(run(dir)).rejects.toThrow("metrics/sales/long.md: ");
  expect(await Bun.file(join(dir, "context", "INDEX.md")).exists()).toBe(false);
});

test("a secret that reaches the output fails the build before anything is written", async () => {
  const dir = await project(salesModel());
  const leaky: PlatformDriver<{ model: SemanticModel }> = {
    ...fakeDriver,
    async extract(source, ctx) {
      const raw = await fakeDriver.extract(source, ctx);
      const token = ctx.secret(source.credentials["token"] ?? { env: "MISSING" }) ?? "";
      raw.gaps.push({
        kind: "note",
        level: "info",
        code: "fake.debug",
        object: { type: "model", name: "Sales" },
        message: `authenticated with ${token}`,
      });
      return raw;
    },
  };
  await expect(run(dir, leaky as PlatformDriver)).rejects.toThrow(
    "manifest.json: contains the value of FAKE_TOKEN",
  );
  expect(await Bun.file(join(dir, "context", "ir-spec.md")).exists()).toBe(false);
});

test("a Metabase source builds end to end from the saved sample", async () => {
  const dir = await mkdtemp(join(tmpdir(), "s2ac-build-"));
  await writeFile(
    join(dir, "s2ac.config.yaml"),
    "version: 1\nsources:\n  - id: sample\n    platform: metabase\n    url: https://metabase.test\n    credentials:\n      api_key: { env: MB_KEY }\n",
  );
  const responses = await loadResponses(
    join(import.meta.dir, "../../../fixtures/metabase/sample-database"),
  );
  const out: string[] = [];
  const logs: string[] = [];
  const code = await build(
    {
      config: undefined,
      out: undefined,
      driverContext: fixtureContext({ responses, env: { MB_KEY: "mb_test_key_for_fake_server" } }),
    },
    { cwd: dir, out: (l) => out.push(l), err: (l) => out.push(l), log: (l) => logs.push(l) },
  );
  expect({ code, out }).toEqual({
    code: EXIT.ok,
    out: ["wrote context (1 source(s), 5 metric(s))"],
  });
  // Progress goes to the log, never to stdout; seconds vary, so they're masked.
  expect(logs.map((l) => l.replace(/\d+\.\d s/, "N s"))).toEqual([
    "config s2ac.config.yaml: 1 source(s), profile default",
    'source "sample" (metabase, https://metabase.test): extracting',
    "  sample: 1 database(s)",
    '  sample: database "Sample Database" (h2): 4 table(s)',
    "  sample: reading values of 4 field(s)",
    "  sample: 1 segment(s); 9 card(s): 5 metric(s), 1 model(s), 3 question(s)",
    "  sample: compiling 6 quer(ies) with /api/dataset/native",
    "  sample: 1 dashboard(s)",
    'source "sample": 5 dataset(s), 5 metric(s), 2 verified quer(ies) in N s',
    'coverage "sample": 1 unmapped, 5 note, 1 skipped (details in manifest.json)',
    expect.stringMatching(/^rendered 1\d file\(s\), \d+\.\d KB \(profile default\)$/),
  ]);
  const index = await Bun.file(join(dir, "context", "INDEX.md")).text();
  expect(index).toContain("[Revenue](metrics/sample/revenue.md)");
  expect(await Bun.file(join(dir, "context", "entities", "sample", "orders.md")).exists()).toBe(
    true,
  );
  // Dashboard prompts belong to the Supaboard hand-off only.
  expect(
    await Bun.file(
      join(dir, "context", "dashboards", "sample", "sales_overview.prompt.md"),
    ).exists(),
  ).toBe(false);
});

test("the supaboard profile also writes the one-file context", async () => {
  const dir = await mkdtemp(join(tmpdir(), "s2ac-build-"));
  await writeFile(
    join(dir, "s2ac.config.yaml"),
    "version: 1\noutput:\n  profile: supaboard\nsources:\n  - id: sample\n    platform: metabase\n    url: https://metabase.test\n    credentials:\n      api_key: { env: MB_KEY }\n",
  );
  // A folder left by an earlier, too-big build is replaced by the one file.
  await mkdir(join(dir, "context", "supaboard-context"), { recursive: true });
  await writeFile(join(dir, "context", "supaboard-context", "INDEX.md"), "stale\n");
  const responses = await loadResponses(
    join(import.meta.dir, "../../../fixtures/metabase/sample-database"),
  );
  const err: string[] = [];
  const code = await build(
    {
      config: undefined,
      out: undefined,
      driverContext: fixtureContext({ responses, env: { MB_KEY: "mb_test_key_for_fake_server" } }),
    },
    { cwd: dir, out: () => {}, err: (l) => err.push(l) },
  );
  expect({ code, err }).toEqual({ code: EXIT.ok, err: [] });
  const markdown = await Bun.file(join(dir, "context", "supaboard-context.md")).text();
  expect(markdown.startsWith("# Business context: Sample Database\n")).toBe(true);
  expect(markdown).toContain("<!-- file: metrics/sample/revenue.md -->");
  expect(await Bun.file(join(dir, "context", "supaboard-bundle.json")).exists()).toBe(false);
  expect(await Bun.file(join(dir, "context", "supaboard-context", "INDEX.md")).exists()).toBe(
    false,
  );
  // One dashboard prompt per BI report, listed in the manifest with the spec version.
  const prompt = await Bun.file(
    join(dir, "context", "dashboards", "sample", "sales_overview.prompt.md"),
  ).text();
  expect(prompt).toContain('# Build the dashboard "Sales overview"');
  expect(prompt).toContain("- Build with: `add_text_widget`, this text:\n\n> Totals include tax.");
  const manifest = await Bun.file(join(dir, "context", "manifest.json")).json();
  expect(manifest.dashboard_prompt_spec).toBe("1.0");
  expect(manifest.files).toContainEqual(
    expect.objectContaining({
      path: "dashboards/sample/sales_overview.prompt.md",
      kind: "dashboard_prompt",
    }),
  );
});

test("manifestPath never records directories outside the config's", () => {
  expect(manifestPath("/work/proj", "/work/proj/models/sales")).toBe("models/sales");
  expect(manifestPath("/work/proj", "/Users/someone/private/sales")).toBe("(outside)/sales");
  expect(manifestPath("/work/proj", "/work/proj")).toBe("(outside)/proj");
});
