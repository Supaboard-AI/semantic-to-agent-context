import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { compareCodeUnits, type DriverContext, redactUrls } from "@s2ac/core";
import { SecretGuard } from "./credentials.ts";
import { createHttpFetch, type HttpOptions, toRequest } from "./http.ts";

/** The real `DriverContext`, plus the guard that knows every secret handed out. */
export interface KitDriverContext extends DriverContext {
  readonly guard: SecretGuard;
}

export interface DriverContextOptions {
  env?: Record<string, string | undefined>;
  /** The underlying fetch; defaults to the global one. */
  fetch?: typeof fetch;
  http?: HttpOptions;
  /** Where progress lines go; silent when unset. */
  log?: (line: string) => void;
  /** Also log every HTTP attempt (method, redacted URL, status, time). Never headers or bodies. */
  verbose?: boolean;
}

/**
 * The context the CLI hands to drivers: environment-variable secrets, the kit's HTTP client
 * (rate limits, timeouts, retries) and the local file system.
 */
export function createDriverContext(options: DriverContextOptions = {}): KitDriverContext {
  const env = options.env ?? Bun.env;
  const guard = new SecretGuard();
  const log = options.log ?? (() => {});
  const base = options.fetch ?? fetch;
  const httpFetch = createHttpFetch(options.verbose ? loggedFetch(base, log) : base, options.http);
  return {
    guard,
    secret: (ref) => {
      // An empty variable counts as unset, so no driver sends an empty token.
      const value = env[ref.env] || undefined;
      if (value !== undefined) guard.register(ref.env, value);
      return value;
    },
    fetch: (input, init) => httpFetch(input, init),
    log,
    readFile: (path) => Bun.file(path).text(),
    readBytes: (path) => Bun.file(path).bytes(),
    listFiles: async (dir) => {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true });
      return entries
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
        .sort(compareCodeUnits);
    },
  };
}

/** Logs each attempt as `GET https://host/api/card → 200 (812 ms)`; URLs lose query and user info. */
function loggedFetch(fetchFn: typeof fetch, log: (line: string) => void): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const request = toRequest(input, init);
    const at = `${request.method} ${redactUrls(request.url)}`;
    const start = performance.now();
    try {
      const response = await fetchFn(request);
      log(`  ${at} → ${response.status} (${Math.round(performance.now() - start)} ms)`);
      return response;
    } catch (error) {
      log(`  ${at} failed: ${error instanceof Error ? error.name : "error"}`);
      throw error;
    }
  }) as typeof fetch;
}
