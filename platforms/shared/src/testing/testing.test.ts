import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  coverageReport,
  type NormalizeResult,
  type PlatformDriver,
  type RawBundle,
  type SemanticModel,
  type SourceConfig,
} from "@s2ac/core";
import { salesModel } from "@s2ac/core/testing";
import { requireSecret } from "../credentials.ts";
import { fetchJson } from "../http.ts";
import { checkNormalize, runSample } from "./check.ts";
import { fakeContext, loadResponses } from "./context.ts";
import { golden, loadBundle, saveBundle } from "./files.ts";

interface Payload {
  name: string;
}

/** A toy driver: the Sales test model, renamed from the payload. */
function driver(normalize?: (raw: RawBundle<Payload>) => NormalizeResult): PlatformDriver<Payload> {
  return {
    platform: "metabase",
    async extract(source, ctx) {
      if (source.input.kind !== "api") throw new Error("api only");
      const key = requireSecret(ctx, source, "api_key");
      const body = await fetchJson<Payload>(ctx.fetch, new URL("api/model", source.input.url), {
        headers: { "x-api-key": key },
      });
      return { platform: "metabase", source: source.id, format: "toy", payload: body, gaps: [] };
    },
    normalize:
      normalize ??
      ((raw) => {
        const model: SemanticModel = { ...salesModel(), id: raw.source, platform: "metabase" };
        model.name = raw.payload.name;
        return { model, report: coverageReport(model, []) };
      }),
  };
}

const raw: RawBundle<Payload> = {
  platform: "metabase",
  source: "bi",
  format: "toy",
  payload: { name: "Sales" },
  gaps: [],
};

const source: SourceConfig = {
  id: "bi",
  platform: "metabase",
  input: { kind: "api", url: "https://bi.example/" },
  credentials: { api_key: { env: "MB_KEY" } },
};

const good = driver().normalize;

describe("checkNormalize", () => {
  test("a well-behaved driver passes", () => {
    const { problems, result } = checkNormalize(driver(), raw);
    expect(problems).toEqual([]);
    expect(result?.model.name).toBe("Sales");
  });

  test("catches impurity and restores the globals afterwards", () => {
    const nowBefore = Date.now;
    const { problems } = checkNormalize(
      driver((r) => {
        const result = good(r);
        result.model.description = `built at ${Date.now()}`;
        return result;
      }),
      raw,
    );
    expect(problems).toEqual(["normalize isn't pure: it called Date.now"]);
    expect(Date.now).toBe(nowBefore);
    expect(typeof Date.now()).toBe("number");
  });

  test("catches mutation, nondeterminism and promises", () => {
    expect(
      checkNormalize(
        driver((r) => {
          r.payload.name = "changed";
          return good(r);
        }),
        raw,
      ).problems,
    ).toEqual(["normalize mutated its input"]);

    let runs = 0;
    expect(
      checkNormalize(
        driver((r) => {
          const result = good(r);
          result.model.description = `run ${++runs}`;
          return result;
        }),
        raw,
      ).problems,
    ).toEqual(["normalize isn't deterministic: two runs differ"]);

    expect(
      checkNormalize(driver((async (r: RawBundle<Payload>) => good(r)) as never), raw).problems,
    ).toEqual(["normalize returned a promise; it must be synchronous"]);
  });

  test("catches a model or report that doesn't match", () => {
    const problems = checkNormalize(
      driver((r) => {
        const result = good(r);
        result.model = { ...result.model, id: "other" };
        result.report = {
          ...result.report,
          counts: { ...result.report.counts, metrics: 0 },
          entries: [
            {
              kind: "note",
              level: "info",
              code: "mb.b",
              object: { type: "x", name: "x" },
              message: "",
            },
            {
              kind: "note",
              level: "error",
              code: "mb.a",
              object: { type: "x", name: "x" },
              message: "",
            },
          ],
        };
        return result;
      }),
      raw,
    ).problems;
    expect(problems).toEqual([
      'model id "other" isn\'t the source "bi"',
      "report counts don't match the model; build the report with coverageReport",
      "report entries aren't sorted; use sortCoverage or coverageReport",
    ]);
  });

  test("catches invalid models and secrets in the output", () => {
    const problems = checkNormalize(
      driver((r) => {
        const result = good(r);
        result.model.metrics[0] = {
          ...(result.model.metrics[0] as SemanticModel["metrics"][number]),
          dataset: "ghost",
        };
        result.model.description = "token mb_live_value";
        return result;
      }),
      raw,
      { secrets: ["mb_live_value"] },
    ).problems;
    expect(problems[0]).toBe("normalize output contains a secret");
    expect(problems.some((p) => p.startsWith("invalid model:") && p.includes("ghost"))).toBe(true);
  });

  test("rejects bundles that aren't JSON-serialisable, and reports throws", () => {
    const bad = {
      ...raw,
      payload: { name: "x", at: new Date(0) },
    } as unknown as RawBundle<Payload>;
    expect(checkNormalize(driver(), bad).problems[0]).toStartWith(
      "the bundle isn't JSON-serialisable",
    );
    expect(
      checkNormalize(
        driver(() => {
          throw new Error("boom");
        }),
        raw,
      ).problems,
    ).toEqual(["normalize threw: boom"]);
  });
});

describe("runSample with an offline context", () => {
  test("extracts from saved responses and checks normalize", async () => {
    const ctx = fakeContext({
      env: { MB_KEY: "mb_live_value" },
      responses: {
        "GET https://bi.example/api/model": (request) =>
          request.headers.get("x-api-key") === "mb_live_value"
            ? Response.json({ name: "Sales" })
            : new Response("", { status: 401 }),
      },
    });
    const result = await runSample(driver() as PlatformDriver, source, ctx);
    expect(result.problems).toEqual([]);
    expect(result.normalized?.model.name).toBe("Sales");
    expect(ctx.requests).toEqual(["GET https://bi.example/api/model"]);
  });

  test("a request without a saved response fails instead of reaching the network", async () => {
    const ctx = fakeContext({ env: { MB_KEY: "mb_live_value" } });
    await expect(runSample(driver() as PlatformDriver, source, ctx)).rejects.toThrow(
      "offline: no saved response for GET https://bi.example/api/model",
    );
  });

  test("a secret leaked into the bundle is reported", async () => {
    const leaky: PlatformDriver<Payload> = {
      ...driver(),
      async extract(s, ctx) {
        return { ...raw, payload: { name: requireSecret(ctx, s, "api_key") } };
      },
    };
    const ctx = fakeContext({ env: { MB_KEY: "mb_live_value" } });
    const result = await runSample(leaky as PlatformDriver, source, ctx);
    expect(result.problems).toContain("extract: the bundle contains a secret");
    expect(result.problems).toContain("normalize output contains a secret");
  });

  test("in-memory files list like the real context", async () => {
    const ctx = fakeContext({
      files: { "/s/b.tmdl": "b", "/s/a/c.tmdl": "c", "/other/x": "x" },
    });
    expect(await ctx.listFiles("/s")).toEqual(["a/c.tmdl", "b.tmdl"]);
    expect(await ctx.readFile("/s/b.tmdl")).toBe("b");
    await expect(ctx.readFile("/s/missing")).rejects.toThrow("ENOENT");
  });
});

describe("saved samples on disk", () => {
  test("loadResponses reads an index of saved bodies", async () => {
    const dir = await mkdtemp(join(tmpdir(), "s2ac-responses-"));
    await writeFile(join(dir, "model.json"), '{"name":"Sales"}');
    await writeFile(join(dir, "dump.txt"), "plain");
    await writeFile(
      join(dir, "responses.json"),
      JSON.stringify({
        "GET https://bi.example/api/model": "model.json",
        "GET https://bi.example/api/dump": { file: "dump.txt", status: 202, headers: { a: "b" } },
      }),
    );
    const ctx = fakeContext({ responses: await loadResponses(dir) });
    expect(await fetchJson<object>(ctx.fetch, "https://bi.example/api/model")).toEqual({
      name: "Sales",
    });
    const dump = await ctx.fetch("https://bi.example/api/dump");
    expect([dump.status, dump.headers.get("a"), await dump.text()]).toEqual([202, "b", "plain"]);

    await writeFile(join(dir, "responses.json"), '{"GET https://x/": "../escape.json"}');
    await expect(loadResponses(dir)).rejects.toThrow("missing file ../escape.json");
  });

  test("bundles round-trip as stable JSON", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "s2ac-bundle-")), "bundle.json");
    await saveBundle(file, raw);
    expect(await loadBundle<Payload>(file)).toEqual(raw);
    expect(await Bun.file(file).text()).toEndWith("}\n");
  });

  test("golden files are read, or rewritten on request", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "s2ac-golden-")), "model.golden.json");
    await expect(golden(file, "new", {})).rejects.toThrow("S2AC_UPDATE_GOLDEN=1");
    expect(await golden(file, "new", { S2AC_UPDATE_GOLDEN: "1" })).toBe("new");
    expect(await golden(file, "changed", {})).toBe("new");
  });
});
