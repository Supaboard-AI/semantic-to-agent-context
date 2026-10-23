import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT, run, TOOL_VERSION } from "./cli.ts";

async function cli(argv: string[], cwd = process.cwd()) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function project(config: string) {
  const dir = await mkdtemp(join(tmpdir(), "s2ac-cli-"));
  await writeFile(join(dir, "s2ac.config.yaml"), config);
  return dir;
}

describe("cli", () => {
  test("--version and --help", async () => {
    expect(await cli(["--version"])).toEqual({ code: EXIT.ok, out: TOOL_VERSION, err: "" });
    const help = await cli(["--help"]);
    expect(help.code).toBe(EXIT.ok);
    expect(help.out).toContain("Usage:");
  });

  test("usage errors exit with 2", async () => {
    expect((await cli([])).code).toBe(EXIT.usage);
    expect((await cli(["frobnicate"])).code).toBe(EXIT.usage);
    expect((await cli(["build", "extra"])).code).toBe(EXIT.usage);
    expect((await cli(["build", "--nope"])).code).toBe(EXIT.usage);
  });

  test("build writes a deterministic manifest", async () => {
    const dir = await project("version: 1\noutput:\n  profile: supaboard\nsources: []\n");
    const first = await cli(["build"], dir);
    expect(first.code).toBe(EXIT.ok);
    expect(first.err).toContain("no sources configured");
    expect((await readdir(join(dir, "context"))).sort()).toEqual([
      "INDEX.md",
      "ir-spec.md",
      "manifest.json",
    ]);
    const manifest = await Bun.file(join(dir, "context", "manifest.json")).text();
    const { files, ...rest } = JSON.parse(manifest);
    expect(files.map((f: { path: string; kind: string }) => [f.path, f.kind])).toEqual([
      ["INDEX.md", "index"],
      ["ir-spec.md", "ir_spec"],
    ]);
    expect(rest).toEqual({
      manifest_version: 1,
      profile: "supaboard",
      schema_version: 1,
      ir_version: 1,
      ir_spec: { version: "1.0", sections: ["reading", "fields"] },
      sources: [],
      coverage: [],
      tool: { name: "s2ac", version: TOOL_VERSION },
    });

    expect((await cli(["build", "--out", "again"], dir)).code).toBe(EXIT.ok);
    expect(await Bun.file(join(dir, "again", "manifest.json")).text()).toBe(manifest);
  });

  test("build fails clearly for platforms without a driver", async () => {
    const dir = await project(
      "version: 1\nsources:\n  - id: sales\n    platform: power-bi\n    path: m\n",
    );
    const result = await cli(["build"], dir);
    expect(result.code).toBe(EXIT.failure);
    expect(result.err).toBe('source "sales": no driver for platform "power-bi" yet');
  });

  test("build reports a missing or invalid config", async () => {
    const empty = await mkdtemp(join(tmpdir(), "s2ac-cli-"));
    expect((await cli(["build"], empty)).err).toContain("no config file found");
    const bad = await project("version: 1\nsources: {}\n");
    const result = await cli(["build"], bad);
    expect(result.code).toBe(EXIT.failure);
    expect(result.err).toContain("sources: expected a list");
  });

  test("load is not implemented yet", async () => {
    expect(await cli(["load", "--dry-run"])).toEqual({
      code: EXIT.failure,
      out: "",
      err: "load is not implemented yet",
    });
  });
});
