/**
 * The kit's HTTP client (docs/plans/platforms.md §3): per-origin rate limiting, per-attempt
 * timeouts, and retries with `Retry-After` or exponential backoff with full jitter.
 */
import { redactUrls } from "@s2ac/core";
import { type Clock, SYSTEM_CLOCK } from "./clock.ts";
import { DEFAULT_RATE_LIMIT, type RateLimit, RateLimiter } from "./rate-limit.ts";

export interface RetryPolicy {
  /** Attempts in total, including the first. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** A longer `Retry-After` is not waited for; the response is returned instead. */
  maxRetryAfterMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 4,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  maxRetryAfterMs: 120_000,
};

export interface HttpOptions {
  retry?: Partial<RetryPolicy>;
  /** Per-attempt timeout. */
  timeoutMs?: number;
  /** Rate limit for an origin (`https://host:port`); defaults to `DEFAULT_RATE_LIMIT`. */
  limits?: (origin: string) => Partial<RateLimit> | undefined;
  clock?: Clock;
  /** Returns a number in [0, 1); used only for backoff jitter. */
  random?: () => number;
}

export const DEFAULT_TIMEOUT_MS = 60_000;

const IDEMPOTENT = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);
/** The server did not process the request, so any method may be retried. */
const RETRY_ANY_METHOD = new Set([429, 503]);
/** The request may have been processed, so only idempotent methods are retried. */
const RETRY_IDEMPOTENT = new Set([408, 500, 502, 504]);

/** Wraps `fetchFn` with rate limiting, timeouts and retries. */
export function createHttpFetch(fetchFn: typeof fetch, options: HttpOptions = {}): typeof fetch {
  const policy = { ...DEFAULT_RETRY, ...options.retry };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const random = options.random ?? Math.random;
  const limiters = new Map<string, RateLimiter>();
  const limiterFor = (origin: string) => {
    let limiter = limiters.get(origin);
    if (limiter === undefined) {
      limiter = new RateLimiter({ ...DEFAULT_RATE_LIMIT, ...options.limits?.(origin) }, clock);
      limiters.set(origin, limiter);
    }
    return limiter;
  };

  const httpFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const base = toRequest(input, init);
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const limiter = limiterFor(new URL(base.url).origin);
    const idempotent = IDEMPOTENT.has(base.method.toUpperCase());

    for (let attempt = 1; ; attempt++) {
      const last = attempt >= policy.maxAttempts;
      const release = await limiter.acquire(callerSignal ?? undefined);
      let response: Response;
      try {
        const timeout = AbortSignal.timeout(timeoutMs);
        const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
        response = await fetchFn(toRequest(base.clone() as Request, { signal }));
      } catch (error) {
        if (callerSignal?.aborted || !idempotent || last) throw error;
        await clock.sleep(backoff(policy, attempt, random), callerSignal ?? undefined);
        continue;
      } finally {
        release();
      }

      const retryable =
        RETRY_ANY_METHOD.has(response.status) ||
        (idempotent && RETRY_IDEMPOTENT.has(response.status));
      if (!retryable || last) return response;
      const retryAfter = parseRetryAfter(response.headers.get("retry-after"), clock.now());
      if (retryAfter !== undefined && retryAfter > policy.maxRetryAfterMs) return response;
      const wait = retryAfter ?? backoff(policy, attempt, random);
      if (response.status === 429) limiter.pauseFor(wait);
      await response.body?.cancel();
      await clock.sleep(wait, callerSignal ?? undefined);
    }
  };
  return httpFetch as typeof fetch;
}

/** `new Request` for any fetch input; the overloads don't accept the union directly. */
export function toRequest(input: string | URL | Request, init?: RequestInit): Request {
  return input instanceof Request ? new Request(input, init) : new Request(String(input), init);
}

/** Full jitter: a random wait up to `min(maxDelayMs, baseDelayMs × 2^(attempt−1))`. */
function backoff(policy: RetryPolicy, attempt: number, random: () => number): number {
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.floor(random() * cap);
}

/**
 * Milliseconds to wait from a `Retry-After` header: delay seconds or an HTTP date. Returns
 * `undefined` for a missing or unreadable header; a date in the past gives 0.
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  if (!/[a-z]/i.test(text)) return undefined;
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** A non-2xx response. Never carries the body, which might echo a token or personal data. */
export class HttpError extends Error {
  readonly method: string;
  readonly status: number;
  /** Without user info, query string or fragment. */
  readonly url: string;

  constructor(method: string, url: string, status: number, statusText = "") {
    const safeUrl = redactUrls(url);
    super(`${method} ${safeUrl} → ${status}${statusText ? ` ${statusText}` : ""}`);
    this.name = "HttpError";
    this.method = method;
    this.status = status;
    this.url = safeUrl;
  }
}

/** Sends the request, throws `HttpError` unless the status is 2xx, and parses the JSON body. */
export async function fetchJson<T = unknown>(
  fetchFn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  url: string | URL,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const response = await fetchFn(url, { ...init, headers });
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(
      (init.method ?? "GET").toUpperCase(),
      String(url),
      response.status,
      response.statusText,
    );
  }
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    // e.g. a suspended Metabase Cloud instance answers 200 with an HTML page. Only the page's
    // <title> is quoted: the body might echo a token or personal data.
    const title = /<title>\s*([^<]{1,80}?)\s*<\/title>/i.exec(text)?.[1];
    const type = response.headers.get("content-type")?.split(";")[0] ?? "no content type";
    throw new Error(
      `${(init.method ?? "GET").toUpperCase()} ${redactUrls(String(url))} returned ${response.status} ${type}, not JSON${title ? ` ("${title}")` : ""}`,
    );
  }
}
