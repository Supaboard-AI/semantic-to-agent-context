import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, findConfigFile, loadConfig, parseConfig } from "./config.ts";

const DIR = "/work/project";

function issuesOf(raw: unknown): string[] {
  try {
    parseConfig(raw, DIR);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues.map((i) => `${i.path}: ${i.message}`);
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("parseConfig", () => {
  test("applies defaults and resolves paths against the config directory", () => {
    const config = parseConfig(
      { version: 1, sources: [{ id: "sales", platform: "power-bi", path: "models/sales" }] },
      DIR,
    );
    expect(config.output).toEqual({ dir: "/work/project/context", profile: "default" });
    expect(config.sources).toEqual([
      {
        id: "sales",
        platform: "power-bi",
        input: { kind: "files", path: "/work/project/models/sales" },
        credentials: {},
      },
    ]);
  });

  test("accepts API sources with env credential references", () => {
    const config = parseConfig(
      {
        version: 1,
        output: { dir: "out", profile: "supaboard" },
        sources: [
          {
            id: "mb",
            platform: "metabase",
            url: "https://mb.example.com/",
            credentials: { api_key: { env: "METABASE_API_KEY" } },
          },
        ],
      },
      DIR,
    );
    expect(config.output).toEqual({ dir: "/work/project/out", profile: "supaboard" });
    expect(config.sources[0]?.input).toEqual({ kind: "api", url: "https://mb.example.com/" });
    expect(config.sources[0]?.credentials).toEqual({ api_key: { env: "METABASE_API_KEY" } });
  });

  test("api_version pins a Tableau server's REST version, as a string", () => {
    const tableau = (extra: object) => ({
      version: 1,
      sources: [{ id: "t", platform: "tableau", url: "https://t.example.com/#/", ...extra }],
    });
    expect(parseConfig(tableau({ api_version: "3.10" }), DIR).sources[0]?.input).toEqual({
      kind: "api",
      url: "https://t.example.com/#/",
      apiVersion: "3.10",
    });
    // YAML reads a bare 3.10 as 3.1.
    expect(() => parseConfig(tableau({ api_version: 3.1 }), DIR)).toThrow(
      "quoted REST API version",
    );
    expect(() => parseConfig(tableau({ platform: "metabase", api_version: "3.19" }), DIR)).toThrow(
      "only applies to a tableau source",
    );
  });

  test("allows an empty source list", () => {
    expect(parseConfig({ version: 1, sources: [] }, DIR).sources).toEqual([]);
  });

  test("rejects inline credentials", () => {
    expect(
      issuesOf({
        version: 1,
        sources: [
          {
            id: "mb",
            platform: "metabase",
            url: "https://x.io",
            credentials: { api_key: "s3cret" },
          },
        ],
      }),
    ).toEqual([
      "sources[0].credentials.api_key: inline credentials are not allowed; reference an environment variable: { env: VAR }",
    ]);
  });

  test("rejects credentials embedded in URLs and non-http protocols, allows plain http", () => {
    const issues = issuesOf({
      version: 1,
      sources: [
        { id: "a", platform: "metabase", url: "https://user:pw@x.io" },
        { id: "b", platform: "metabase", url: "ftp://x.io" },
        { id: "d", platform: "metabase", url: "http://10.10.30.21" },
        { id: "c", platform: "metabase", url: "http://localhost:3000" },
      ],
    });
    expect(issues).toEqual([
      "sources[0].url: must not contain credentials; use `credentials`",
      "sources[1].url: must start with https:// or http://",
    ]);
  });

  test("rejects unknown keys, so typos and stray secrets never pass silently", () => {
    expect(
      issuesOf({
        version: 1,
        sources: [{ id: "a", platform: "looker", path: "x", password: "p" }],
      }),
    ).toEqual([
      "sources[0].password: unknown key (allowed: id, platform, path, url, api_version, credentials)",
    ]);
    expect(issuesOf({ version: 1, sources: [], ouput: {} })).toEqual([
      "ouput: unknown key (allowed: version, output, sources)",
    ]);
  });

  test("reports every problem at once", () => {
    expect(
      issuesOf({
        version: 2,
        output: { profile: "fancy" },
        sources: [
          { id: "Bad Id", platform: "excel" },
          { id: "dup", platform: "tableau", path: "a" },
          { id: "dup", platform: "tableau", path: "b", url: "https://x.io" },
          { id: "dup", platform: "tableau", path: "c" },
          "nope",
        ],
      }),
    ).toEqual([
      "version: must be 1",
      "output.profile: expected one of: default, supaboard",
      "sources[0].id: expected lowercase letters and digits, separated by single underscores",
      "sources[0].platform: expected one of: power-bi, metabase, tableau, looker",
      "sources[0].path: set exactly one of `path` (file input) or `url` (API input)",
      "sources[2].path: set exactly one of `path` (file input) or `url` (API input)",
      'sources[3].id: duplicate id "dup"',
      "sources[4]: expected a mapping",
    ]);
  });

  test("rejects a missing source list and bad env names", () => {
    expect(issuesOf({ version: 1 })).toEqual(["sources: expected a list (it may be empty)"]);
    expect(
      issuesOf({
        version: 1,
        sources: [
          {
            id: "a",
            platform: "metabase",
            url: "https://x.io",
            credentials: { k: { env: "lower" } },
          },
        ],
      }),
    ).toEqual([
      "sources[0].credentials.k.env: expected an environment variable name such as METABASE_API_KEY",
    ]);
  });
});

describe("loadConfig", () => {
  test("reads YAML and JSON, and reports parse errors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "s2ac-config-"));
    await writeFile(
      join(dir, "s2ac.config.yaml"),
      "version: 1\nsources:\n  - id: a\n    platform: power-bi\n    path: m\n",
    );
    await writeFile(join(dir, "other.json"), JSON.stringify({ version: 1, sources: [] }));
    await writeFile(join(dir, "broken.yaml"), "version: [1\n");

    expect(findConfigFile(dir)).toBe(join(dir, "s2ac.config.yaml"));
    expect(findConfigFile(dir, "other.json")).toBe(join(dir, "other.json"));

    const yaml = await loadConfig(join(dir, "s2ac.config.yaml"));
    expect(yaml.sources[0]?.input).toEqual({ kind: "files", path: join(dir, "m") });
    expect((await loadConfig(join(dir, "other.json"))).sources).toEqual([]);
    await expect(loadConfig(join(dir, "broken.yaml"))).rejects.toThrow(/parse error/);
    await expect(loadConfig(join(dir, "missing.yaml"))).rejects.toThrow(/not found/);
  });

  test("finds nothing in an empty directory", async () => {
    expect(findConfigFile(await mkdtemp(join(tmpdir(), "s2ac-empty-")))).toBeUndefined();
  });
});
