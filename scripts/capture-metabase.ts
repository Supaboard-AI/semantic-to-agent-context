/**
 * Captures a Metabase saved sample (docs/plans/platforms.md §9): runs the driver's `extract`
 * against a live instance, trims every response with the driver's own trim functions, replaces the
 * host with https://metabase.test and scrubs `host` values, then writes `responses.json` and one
 * body file per request. Review the folder before committing it.
 *
 * Usage: METABASE_API_KEY=... bun scripts/capture-metabase.ts <metabase-url> <out-dir>
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { SourceConfig } from "@s2ac/core";
import { metabaseDriver, trimResponse } from "@s2ac/metabase";
import { createDriverContext, toRequest } from "@s2ac/platforms-shared";
import { bodyKey } from "@s2ac/platforms-shared/testing";

const SAMPLE_ORIGIN = "https://metabase.test";

const [url, out] = Bun.argv.slice(2);
if (url === undefined || out === undefined) {
  console.error(
    "usage: METABASE_API_KEY=... bun scripts/capture-metabase.ts <metabase-url> <out-dir>",
  );
  process.exit(2);
}

const index: Record<string, string> = {};
const bodies = new Map<string, string>();
const recording = async (input: string | URL | Request, init?: RequestInit) => {
  const request = toRequest(input, init);
  const sent = request.method === "GET" ? "" : await request.clone().text();
  const response = await fetch(request);
  if (!response.ok) return response;
  const at = new URL(request.url);
  const trimmed = scrub(trimResponse(request.method, at.pathname, await response.clone().json()));
  let key = `${request.method} ${SAMPLE_ORIGIN}${at.pathname}${at.search}`;
  if (sent !== "") key = `${key} ${bodyKey(sent)}`;
  const file = `${String(bodies.size + 1).padStart(3, "0")}-${at.pathname.replace(/^\/api\//, "").replace(/[^a-z0-9]+/gi, "-")}.json`;
  index[key] = file;
  // Key order is kept as the API sent it: replayed POST bodies must hash the same.
  bodies.set(file, `${JSON.stringify(trimmed, null, 2)}\n`);
  return response;
};

const source: SourceConfig = {
  id: "sample",
  platform: "metabase",
  input: { kind: "api", url },
  credentials: { api_key: { env: "METABASE_API_KEY" } },
};
const ctx = createDriverContext({
  env: { METABASE_API_KEY: Bun.env["METABASE_API_KEY"] },
  fetch: recording as typeof fetch,
});
const raw = await metabaseDriver.extract(source, ctx);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const [file, text] of bodies) await Bun.write(join(out, file), text);
await Bun.write(join(out, "responses.json"), `${JSON.stringify(index, null, 2)}\n`);
console.log(`wrote ${bodies.size} response(s) to ${out}; ${raw.gaps.length} extraction gap(s)`);
for (const gap of raw.gaps) console.log(`  ${gap.code}: ${gap.object.name}: ${gap.message}`);

/** Replaces every `host` value, so warehouse hostnames never reach a committed sample. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, k === "host" ? "warehouse.test" : scrub(v)]),
  );
}
