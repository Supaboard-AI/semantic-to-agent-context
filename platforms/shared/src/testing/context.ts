import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits } from "@s2ac/core";
import { createDriverContext, type KitDriverContext } from "../context.ts";
import { type HttpOptions, toRequest } from "../http.ts";

/** A saved response, or a function that builds one from the request. */
export type SavedResponse =
  | {
      status?: number;
      headers?: Record<string, string>;
      json?: unknown;
      text?: string;
      bytes?: Uint8Array;
    }
  | ((request: Request) => Response | Promise<Response>);

export interface FakeContextOptions {
  /** In-memory files by absolute `/`-separated path. Ignored by `fixtureContext`. */
  files?: Record<string, string | Uint8Array>;
  /**
   * Saved responses by `"METHOD url"`, e.g. `"GET https://bi.example/api/card"`. A request with a
   * body falls back to `"METHOD url body:<hash>"` (see `bodyKey`).
   */
  responses?: Record<string, SavedResponse>;
  env?: Record<string, string | undefined>;
  /** Runs saved responses through the kit's HTTP client, e.g. to test retries with a `FakeClock`. */
  http?: HttpOptions;
}

/** A driver context that can never reach the network. */
export interface FakeDriverContext extends KitDriverContext {
  /** `"METHOD url"` of every request, in order (retries included). */
  readonly requests: string[];
}

/** An in-memory context: files from `files`, responses from `responses`, secrets from `env`. */
export function fakeContext(options: FakeContextOptions = {}): FakeDriverContext {
  const files = options.files ?? {};
  const base = offline(options);
  return {
    ...base,
    readFile: async (path) => {
      const file = files[path];
      if (file === undefined) throw new Error(`ENOENT: no such file in the fake context: ${path}`);
      return typeof file === "string" ? file : new TextDecoder().decode(file);
    },
    readBytes: async (path) => {
      const file = files[path];
      if (file === undefined) throw new Error(`ENOENT: no such file in the fake context: ${path}`);
      return typeof file === "string" ? new TextEncoder().encode(file) : file;
    },
    listFiles: async (dir) => {
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      return Object.keys(files)
        .filter((path) => path.startsWith(prefix))
        .map((path) => path.slice(prefix.length))
        .sort(compareCodeUnits);
    },
  };
}

/** Real file reads (for fixture folders) with offline, saved-response-only HTTP. */
export function fixtureContext(options: Omit<FakeContextOptions, "files"> = {}): FakeDriverContext {
  return offline(options);
}

function offline(options: FakeContextOptions): FakeDriverContext {
  const responses = options.responses ?? {};
  const requests: string[] = [];
  const replay = async (input: string | URL | Request, init?: RequestInit) => {
    const request = toRequest(input, init);
    let key = `${request.method} ${request.url}`;
    requests.push(key);
    // Requests with a body (several POSTs to one URL) are told apart by a hash of the body.
    if (responses[key] === undefined && request.body !== null) {
      key = `${key} ${bodyKey(await request.clone().text())}`;
    }
    const saved = responses[key];
    if (saved === undefined) throw new Error(`offline: no saved response for ${key}`);
    if (typeof saved === "function") return saved(request);
    const headers = new Headers(saved.headers);
    let body: string | Uint8Array | null = saved.bytes ?? saved.text ?? null;
    if (saved.json !== undefined) {
      body = JSON.stringify(saved.json);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    }
    return new Response(body, { status: saved.status ?? 200, headers });
  };
  const ctx = createDriverContext({
    env: options.env ?? {},
    fetch: replay as typeof fetch,
    // Without explicit options, no retries or rate limits: each request is replayed once.
    http: options.http ?? { retry: { maxAttempts: 1 }, limits: () => UNLIMITED },
  });
  return { ...ctx, requests };
}

const UNLIMITED = { ratePerSecond: 1e9, burst: 1e9, maxConcurrent: 1e9 };

/** `body:<first 16 hex of sha256>`: the suffix of a saved response's key for a request body. */
export function bodyKey(body: string): string {
  return `body:${new Bun.CryptoHasher("sha256").update(body).digest("hex").slice(0, 16)}`;
}

/**
 * Reads `<dir>/responses.json`, an index from `"METHOD url"` to a body file (or
 * `{file, status, headers}`) in the same folder. `.json` bodies are parsed; others are text.
 */
export async function loadResponses(dir: string): Promise<Record<string, SavedResponse>> {
  const index = JSON.parse(await Bun.file(join(dir, "responses.json")).text()) as Record<
    string,
    string | { file: string; status?: number; headers?: Record<string, string> }
  >;
  const available = new Set(await readdir(dir));
  const out: Record<string, SavedResponse> = {};
  for (const [key, entry] of Object.entries(index)) {
    const spec = typeof entry === "string" ? { file: entry } : entry;
    if (!available.has(spec.file) || /[/\\]/.test(spec.file)) {
      throw new Error(`responses.json: "${key}" points to a missing file ${spec.file}`);
    }
    const text = await Bun.file(join(dir, spec.file)).text();
    const response: Exclude<SavedResponse, (r: Request) => unknown> = spec.file.endsWith(".json")
      ? { json: JSON.parse(text) }
      : { text };
    if (spec.status !== undefined) response.status = spec.status;
    if (spec.headers !== undefined) response.headers = spec.headers;
    out[key] = response;
  }
  return out;
}
