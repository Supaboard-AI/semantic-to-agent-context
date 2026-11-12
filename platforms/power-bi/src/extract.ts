/**
 * Power BI extract (docs/plans/platforms.md §10): a PBIP/TMDL folder, or the Fabric REST API
 * (`getDefinition`, with the Admin Scanner as a fallback when that is refused).
 */
import type { DriverContext, RawBundle, SourceConfig } from "@s2ac/core";
import {
  type Clock,
  CoverageCollector,
  fetchJson,
  HttpError,
  limitFetch,
  parseRetryAfter,
  RateLimiter,
  SYSTEM_CLOCK,
} from "@s2ac/platforms-shared";
import { FABRIC_SCOPE, POWER_BI_SCOPE, tokenSource } from "./auth.ts";
import { FORMAT_SCANNER, FORMAT_TMDL, isModelFile, type PbiPayload } from "./payload.ts";
import { type ScannerDataset, trimScannerDataset } from "./scanner.ts";

/** Fabric item URL: `https://api.fabric.microsoft.com/v1/workspaces/<ws>/semanticModels/<id>`. */
const ITEM_URL =
  /^(https:\/\/[^/]+\/v1)\/workspaces\/([0-9a-f-]{36})\/semanticModels\/([0-9a-f-]{36})\/?$/i;
const POWER_BI_API = "https://api.powerbi.com/v1.0/myorg";
/** Long-running operations: poll at most this many times. */
const MAX_POLLS = 120;
const DEFAULT_POLL_MS = 2000;
/** The Scanner's documented quota: 500 requests per hour, 16 at a time. */
const SCANNER_LIMIT = { ratePerSecond: 500 / 3600, burst: 16, maxConcurrent: 16 };

export interface ExtractOptions {
  clock?: Clock;
}

export function createExtract(options: ExtractOptions = {}) {
  const clock = options.clock ?? SYSTEM_CLOCK;
  return async function extract(
    source: SourceConfig,
    ctx: DriverContext,
  ): Promise<RawBundle<PbiPayload>> {
    if (source.input.kind === "files") return extractFiles(source, source.input.path, ctx);
    return extractApi(source, source.input.url, ctx, clock);
  };
}

// ── Files ───────────────────────────────────────────────────────────────────────────────────

/**
 * `path` is a `*.SemanticModel` folder, or a folder holding exactly one (a PBIP project).
 * Returns the model folder relative to `path` ("" when it is `path` itself).
 */
export function findModelFolder(paths: readonly string[], suffix: string): string[] {
  if (paths.some((p) => p.startsWith("definition/"))) return [""];
  const folders = new Set<string>();
  for (const p of paths) {
    const m = new RegExp(`^(.*?[^/]*\\.${suffix})/`).exec(p);
    if (m?.[1] !== undefined) folders.add(`${m[1]}/`);
  }
  return [...folders].sort();
}

async function extractFiles(
  source: SourceConfig,
  dir: string,
  ctx: DriverContext,
): Promise<RawBundle<PbiPayload>> {
  const paths = await ctx.listFiles(dir);
  const folders = findModelFolder(paths, "SemanticModel");
  if (folders.length !== 1) {
    throw new Error(
      folders.length === 0
        ? `source "${source.id}": no *.SemanticModel folder with a definition/ folder under the path (TMDL format is required; TMSL model.bim is not read)`
        : `source "${source.id}": ${folders.length} semantic models under the path; point it at one *.SemanticModel folder`,
    );
  }
  const prefix = folders[0] ?? "";
  const files: Record<string, string> = {};
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const rel = p.slice(prefix.length);
    if (isModelFile(rel)) files[rel] = await ctx.readFile(`${dir}/${p}`);
  }
  const folderName =
    prefix === ""
      ? (dir.split("/").filter(Boolean).pop() ?? "")
      : (prefix.slice(0, -1).split("/").pop() ?? "");
  return {
    platform: "power-bi",
    source: source.id,
    format: FORMAT_TMDL,
    payload: { name: folderName.replace(/\.SemanticModel$/, ""), files },
    gaps: [],
  };
}

// ── Fabric API ──────────────────────────────────────────────────────────────────────────────

interface DefinitionPart {
  path: string;
  payload: string;
  payloadType?: string;
}

async function extractApi(
  source: SourceConfig,
  url: string,
  ctx: DriverContext,
  clock: Clock,
): Promise<RawBundle<PbiPayload>> {
  const match = ITEM_URL.exec(url);
  if (!match) {
    throw new Error(
      `source "${source.id}": url must be a Fabric semantic model, https://api.fabric.microsoft.com/v1/workspaces/<workspace id>/semanticModels/<model id>`,
    );
  }
  const [, base, workspace, modelId] = match as unknown as [string, string, string, string];
  const tokens = tokenSource(ctx, source);
  const coverage = new CoverageCollector("pbi");
  const object = { type: "semantic_model", id: modelId, name: modelId };
  const fabric = async () => ({ authorization: `Bearer ${await tokens(FABRIC_SCOPE)}` });
  const itemUrl = `${base}/workspaces/${workspace}/semanticModels/${modelId}`;

  let name = modelId;
  try {
    const item = await fetchJson<{ displayName?: string }>(ctx.fetch, itemUrl, {
      headers: await fabric(),
    });
    if (typeof item.displayName === "string") name = item.displayName;
  } catch (error) {
    coverage.httpError(error, object);
  }
  object.name = name;

  const definition = await getDefinition(itemUrl, ctx, clock, fabric, coverage, object);
  if (definition !== undefined) {
    const files: Record<string, string> = {};
    for (const part of definition) {
      if (!isModelFile(part.path)) continue;
      if (part.payloadType !== undefined && part.payloadType !== "InlineBase64") continue;
      files[part.path] = Buffer.from(part.payload, "base64").toString("utf8").replace(/^﻿/, "");
    }
    return {
      platform: "power-bi",
      source: source.id,
      format: FORMAT_TMDL,
      payload: { name, files },
      gaps: coverage.entries(),
    };
  }

  ctx.log?.(`${source.id}: getDefinition refused; falling back to the Admin Scanner`);
  coverage.partial(
    "scanner_fallback",
    object,
    "getDefinition was refused, so the model was read through the Admin Scanner, which loses detail",
  );
  const powerBi = async () => ({ authorization: `Bearer ${await tokens(POWER_BI_SCOPE)}` });
  const scanned = await scan(workspace, modelId, ctx, clock, powerBi);
  return {
    platform: "power-bi",
    source: source.id,
    format: FORMAT_SCANNER,
    payload: { name: scanned.name || name, files: {}, scanner: scanned },
    gaps: coverage.entries(),
  };
}

/**
 * `POST getDefinition?format=TMDL`: 200 with the parts, or 202 and a long-running operation.
 * Returns undefined (with a gap) when the model can't be read this way.
 */
async function getDefinition(
  itemUrl: string,
  ctx: DriverContext,
  clock: Clock,
  auth: () => Promise<Record<string, string>>,
  coverage: CoverageCollector,
  object: { type: string; id: string; name: string },
): Promise<DefinitionPart[] | undefined> {
  const response = await ctx.fetch(`${itemUrl}/getDefinition?format=TMDL`, {
    method: "POST",
    headers: { ...(await auth()), accept: "application/json" },
  });
  let body: unknown;
  if (response.status === 202) {
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (location === null) throw new Error("getDefinition answered 202 without a Location header");
    body = await pollOperation(location, response.headers.get("retry-after"), ctx, clock, auth);
  } else if (response.ok) {
    body = await response.json();
  } else {
    const code = await errorCode(response);
    if (response.status === 401 || response.status === 403) {
      coverage.permission(
        "getdefinition_forbidden",
        object,
        `getDefinition returned ${response.status}${code ? ` (${code})` : ""}; it needs read and write permission on the model`,
      );
      return undefined;
    }
    if (code !== undefined && /label|sensitivity|protected/i.test(code)) {
      coverage.permission(
        "sensitivity_label",
        object,
        `getDefinition refused the model (${code}): a sensitivity label with protection blocks exporting its definition`,
      );
      return undefined;
    }
    if (code === "OperationNotSupportedForItem") {
      coverage.unsupported(
        "operation_not_supported",
        object,
        "getDefinition is not supported for this model (e.g. a push or Excel-based model)",
      );
      return undefined;
    }
    throw new HttpError("POST", `${itemUrl}/getDefinition`, response.status, response.statusText);
  }
  const parts = (body as { definition?: { parts?: DefinitionPart[] } | null } | undefined)
    ?.definition?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    coverage.partial(
      "null_definition",
      object,
      "getDefinition returned no definition (this happens for some Direct Lake models)",
    );
    return undefined;
  }
  return parts;
}

/** Polls a Fabric long-running operation, then reads its `/result`. */
async function pollOperation(
  location: string,
  retryAfter: string | null,
  ctx: DriverContext,
  clock: Clock,
  auth: () => Promise<Record<string, string>>,
): Promise<unknown> {
  let wait = parseRetryAfter(retryAfter, clock.now()) ?? DEFAULT_POLL_MS;
  for (let i = 0; i < MAX_POLLS; i++) {
    await clock.sleep(wait);
    const response = await ctx.fetch(location, {
      headers: { ...(await auth()), accept: "application/json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError("GET", location, response.status, response.statusText);
    }
    const state = (await response.json()) as { status?: string };
    if (state.status === "Succeeded") {
      return fetchJson(ctx.fetch, `${location.replace(/\/$/, "")}/result`, {
        headers: await auth(),
      });
    }
    if (state.status === "Failed" || state.status === "Undefined") {
      throw new Error(`the getDefinition operation ended with status ${state.status}`);
    }
    wait = parseRetryAfter(response.headers.get("retry-after"), clock.now()) ?? DEFAULT_POLL_MS;
  }
  throw new Error(`the getDefinition operation did not finish after ${MAX_POLLS} polls`);
}

/** Only the error code: Fabric error messages can quote names we don't want in logs. */
async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { errorCode?: unknown };
    return typeof body.errorCode === "string" && /^[A-Za-z]+$/.test(body.errorCode)
      ? body.errorCode
      : undefined;
  } catch {
    return undefined;
  }
}

// ── Admin Scanner ───────────────────────────────────────────────────────────────────────────

async function scan(
  workspace: string,
  modelId: string,
  ctx: DriverContext,
  clock: Clock,
  auth: () => Promise<Record<string, string>>,
): Promise<ScannerDataset> {
  const limited = limitFetch(ctx.fetch as typeof fetch, new RateLimiter(SCANNER_LIMIT, clock));
  const admin = `${POWER_BI_API}/admin/workspaces`;
  const started = await fetchJson<{ id?: string }>(
    limited,
    `${admin}/getInfo?lineage=false&datasourceDetails=true&datasetSchema=true&datasetExpressions=true`,
    {
      method: "POST",
      headers: { ...(await auth()), "content-type": "application/json" },
      body: JSON.stringify({ workspaces: [workspace] }),
    },
  );
  if (typeof started.id !== "string" || !/^[0-9a-f-]+$/i.test(started.id)) {
    throw new Error("the Scanner getInfo response had no scan id");
  }
  for (let i = 0; ; i++) {
    if (i >= MAX_POLLS) throw new Error(`the Scanner did not finish after ${MAX_POLLS} polls`);
    await clock.sleep(DEFAULT_POLL_MS);
    const status = await fetchJson<{ status?: string }>(
      limited,
      `${admin}/scanStatus/${started.id}`,
      { headers: await auth() },
    );
    if (status.status === "Succeeded") break;
    if (status.status === "Failed") throw new Error("the Scanner scan failed");
  }
  const result = await fetchJson<{
    workspaces?: Array<{ datasets?: Array<Record<string, unknown>> }>;
  }>(limited, `${admin}/scanResult/${started.id}`, { headers: await auth() });
  const dataset = (result.workspaces ?? [])
    .flatMap((w) => w.datasets ?? [])
    .find((d) => typeof d["id"] === "string" && d["id"].toLowerCase() === modelId.toLowerCase());
  if (dataset === undefined)
    throw new Error("the Scanner result does not include the semantic model");
  return trimScannerDataset(dataset);
}
