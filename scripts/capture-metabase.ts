/**
 * Captures a Metabase saved sample (docs/plans/platforms.md §9): runs the driver's `extract` and
 * `extractPresentation` against the Metabase source in an s2ac config, trims every response with
 * the driver's own trim functions, replaces the host with https://metabase.test, scrubs `host`
 * values and (unless --keep-values) field values, then writes `responses.json` and one body file
 * per request. Review the folder before committing it.
 *
 * Usage: bun scripts/capture-metabase.ts [--config s2ac.config.yaml] [--source <id>] [--keep-values] <out-dir>
 * The API key comes from the env var the config names (e.g. METABASE_API_KEY, or a git-ignored .env).
 */
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { metabaseDriver, trimResponse } from "@s2ac/metabase";
import { createDriverContext, toRequest } from "@s2ac/platforms-shared";
import { bodyKey } from "@s2ac/platforms-shared/testing";
import { loadConfig } from "../cli/src/config.ts";

const SAMPLE_ORIGIN = "https://metabase.test";
const USAGE =
  "usage: bun scripts/capture-metabase.ts [--config s2ac.config.yaml] [--source <id>] [--keep-values] <out-dir>";

const { values: opts, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    config: { type: "string", default: "s2ac.config.yaml" },
    source: { type: "string" },
    "keep-values": { type: "boolean", default: false },
  },
});
const [out] = positionals;
if (out === undefined) {
  console.error(USAGE);
  process.exit(2);
}
const config = await loadConfig(resolve(opts.config));
const metabase = config.sources.filter(
  (s) => s.platform === "metabase" && (opts.source === undefined || s.id === opts.source),
);
const source = metabase[0];
if (source === undefined || metabase.length > 1) {
  console.error(
    `${opts.config}: expected exactly one Metabase source${opts.source ? ` with id "${opts.source}"` : "; pick one with --source"}`,
  );
  process.exit(2);
}

const NOT_FOUND = "000-not-found.json";
const index: Record<string, string | { file: string; status: number }> = {};
const bodies = new Map<string, string>();
let saved = 0;
const recording = async (input: string | URL | Request, init?: RequestInit) => {
  const request = toRequest(input, init);
  const sent = request.method === "GET" ? "" : await request.clone().text();
  const response = await fetch(request);
  const at = new URL(request.url);
  // A 404 (e.g. no Data Studio before 0.59) is part of what extract saw: record it, bodiless.
  if (response.status === 404 && sent === "") {
    index[`${request.method} ${SAMPLE_ORIGIN}${at.pathname}${at.search}`] = {
      file: NOT_FOUND,
      status: 404,
    };
    bodies.set(NOT_FOUND, "{}\n");
    return response;
  }
  // Not OK, or not JSON (a suspended instance answers with HTML): fetchJson reports it.
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) return response;
  let trimmed = scrub(trimResponse(request.method, at.pathname, await response.clone().json()));
  if (!opts["keep-values"] && /^\/api\/field\/\d+\/values$/.test(at.pathname)) {
    trimmed = scrubValues(trimmed);
  }
  let key = `${request.method} ${SAMPLE_ORIGIN}${at.pathname}${at.search}`;
  if (sent !== "") key = `${key} ${bodyKey(sent)}`;
  const file = `${String(++saved).padStart(3, "0")}-${at.pathname.replace(/^\/api\//, "").replace(/[^a-z0-9]+/gi, "-")}.json`;
  index[key] = file;
  // Key order is kept as the API sent it: replayed POST bodies must hash the same.
  bodies.set(file, `${JSON.stringify(trimmed, null, 2)}\n`);
  return response;
};

const ctx = createDriverContext({ env: Bun.env, fetch: recording as typeof fetch });
const raw = await metabaseDriver.extract(source, ctx);
const presentation = await metabaseDriver.extractPresentation?.(source, ctx);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const [file, text] of bodies) await Bun.write(join(out, file), text);
await Bun.write(join(out, "responses.json"), `${JSON.stringify(index, null, 2)}\n`);
const gaps = [...raw.gaps, ...(presentation?.gaps ?? [])];
console.log(`wrote ${bodies.size} response(s) to ${out}; ${gaps.length} extraction gap(s)`);
for (const gap of gaps) console.log(`  ${gap.code}: ${gap.object.name}: ${gap.message}`);

/** Replaces every `host` value, so warehouse hostnames never reach a committed sample. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, k === "host" ? "warehouse.test" : scrub(v)]),
  );
}

/** Field values are real data: keep their count and shape, not their text. */
function scrubValues(body: unknown): unknown {
  const b = body as { values?: unknown[] };
  return { ...b, values: (b.values ?? []).map((_, i) => `value ${i + 1}`) };
}
