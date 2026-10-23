import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDriverContext } from "./context.ts";

test("lists files recursively as sorted /-separated relative paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "s2ac-ctx-"));
  await mkdir(join(dir, "tables", "nested"), { recursive: true });
  for (const f of ["b.tmdl", "tables/Sales.tmdl", "tables/nested/x.json", "a.tmdl"]) {
    await writeFile(join(dir, f), f);
  }
  const ctx = createDriverContext({ env: {} });
  expect(await ctx.listFiles(dir)).toEqual([
    "a.tmdl",
    "b.tmdl",
    "tables/Sales.tmdl",
    "tables/nested/x.json",
  ]);
  expect(await ctx.readFile(join(dir, "a.tmdl"))).toBe("a.tmdl");
});

test("resolves secrets only from the given environment, and guards what it hands out", () => {
  const ctx = createDriverContext({
    env: { TOKEN: "t0ken-value", EMPTY: "", OTHER: "unused-value" },
  });
  expect(ctx.secret({ env: "TOKEN" })).toBe("t0ken-value");
  expect(ctx.secret({ env: "MISSING" })).toBeUndefined();
  expect(ctx.secret({ env: "EMPTY" })).toBeUndefined();
  expect(ctx.guard.leaks("x t0ken-value y")).toEqual(["TOKEN"]);
  // Never handed out, so not guarded (and never read by the guard).
  expect(ctx.guard.leaks("unused-value")).toEqual([]);
});

test("fetch goes through the kit's HTTP client", async () => {
  const seen: string[] = [];
  let calls = 0;
  const ctx = createDriverContext({
    env: {},
    fetch: (async (input: Request) => {
      seen.push(`${input.method} ${input.url}`);
      calls++;
      return calls === 1
        ? new Response("busy", { status: 503, headers: { "retry-after": "0" } })
        : Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  const response = await ctx.fetch("https://bi.example/api/x");
  expect(await response.json()).toEqual({ ok: true });
  expect(seen).toEqual(["GET https://bi.example/api/x", "GET https://bi.example/api/x"]);
});

test("verbose mode logs each request without its query string or headers", async () => {
  const lines: string[] = [];
  const ctx = createDriverContext({
    env: {},
    fetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    log: (line) => lines.push(line),
    verbose: true,
  });
  await ctx.fetch("https://bi.example/api/card?f=all", { headers: { "x-api-key": "secret-key" } });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^ {2}GET https:\/\/bi\.example\/api\/card → 200 \(\d+ ms\)$/);
});
