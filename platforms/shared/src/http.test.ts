import { describe, expect, test } from "bun:test";
import { FakeClock } from "./clock.ts";
import { createHttpFetch, fetchJson, HttpError, parseRetryAfter } from "./http.ts";

type Step = number | Response | Error;

/** A fetch that plays `steps` in order: a status, a response, or a thrown error. */
function script(steps: Step[]) {
  const calls: Array<{ method: string; url: string; body: string }> = [];
  const fn = async (request: Request) => {
    calls.push({ method: request.method, url: request.url, body: await request.text() });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)] as Step;
    if (step instanceof Error) throw step;
    if (step instanceof Response) return step;
    return new Response(`status ${step}`, { status: step });
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

function client(steps: Step[], options: { random?: () => number; maxAttempts?: number } = {}) {
  const clock = new FakeClock(1_000_000);
  const s = script(steps);
  const http = createHttpFetch(s.fetch, {
    clock,
    random: options.random ?? (() => 0.5),
    retry: { maxAttempts: options.maxAttempts ?? 4 },
  });
  return { http, clock, calls: s.calls };
}

describe("retries", () => {
  test("retries 503 and 429 for any method, honouring Retry-After", async () => {
    const { http, clock, calls } = client([
      new Response("", { status: 429, headers: { "Retry-After": "3" } }),
      503,
      200,
    ]);
    const response = await http("https://bi.example/v1/x/getDefinition", {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(calls.map((c) => c.body)).toEqual(["{}", "{}", "{}"]); // body resent each time
    // 3 s from Retry-After; then jittered backoff for attempt 2: 0.5 × min(30 s, 500 ms × 2).
    expect(clock.slept).toEqual([3000, 500]);
  });

  test("retries 5xx, 408 and network errors only for idempotent methods", async () => {
    for (const step of [500, 502, 504, 408, new TypeError("connection reset")] as Step[]) {
      const get = client([step, 200]);
      expect((await get.http("https://bi.example/a")).status).toBe(200);
      expect(get.calls).toHaveLength(2);

      const post = client([step, 200]);
      const result = post.http("https://bi.example/a", { method: "POST", body: "x" });
      if (step instanceof Error) await expect(result).rejects.toThrow("connection reset");
      else expect((await result).status).toBe(step as number);
      expect(post.calls).toHaveLength(1);
    }
  });

  test("never retries other statuses", async () => {
    for (const status of [400, 401, 403, 404, 501]) {
      const { http, calls } = client([status, 200]);
      expect((await http("https://bi.example/a")).status).toBe(status);
      expect(calls).toHaveLength(1);
    }
  });

  test("gives up after maxAttempts and returns the last response", async () => {
    const { http, calls, clock } = client([503], { random: () => 0.999 });
    expect((await http("https://bi.example/a")).status).toBe(503);
    expect(calls).toHaveLength(4);
    // full jitter caps: 500, 1000, 2000 ms
    expect(clock.slept).toEqual([499, 999, 1998]);
  });

  test("rethrows the network error after the last attempt", async () => {
    const { http, calls } = client([new TypeError("offline")], { maxAttempts: 2 });
    await expect(http("https://bi.example/a")).rejects.toThrow("offline");
    expect(calls).toHaveLength(2);
  });

  test("returns instead of waiting when Retry-After is longer than the cap", async () => {
    const { http, calls, clock } = client([
      new Response("", { status: 429, headers: { "retry-after": "3600" } }),
      200,
    ]);
    expect((await http("https://bi.example/a")).status).toBe(429);
    expect(calls).toHaveLength(1);
    expect(clock.slept).toEqual([]);
  });

  test("a caller abort is never retried", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const { http, calls } = client([200]);
    await expect(http("https://bi.example/a", { signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(calls).toHaveLength(0);
  });

  test("a 429 pauses the whole origin", async () => {
    const clock = new FakeClock(0);
    let n = 0;
    const starts: Array<[string, number]> = [];
    const fake = (async (request: Request) => {
      starts.push([new URL(request.url).pathname, clock.now()]);
      n++;
      return n === 1
        ? new Response("", { status: 429, headers: { "retry-after": "10" } })
        : new Response("ok");
    }) as unknown as typeof fetch;
    const http = createHttpFetch(fake, { clock, random: () => 0 });
    await http("https://bi.example/first");
    await http("https://bi.example/second");
    await http("https://other.example/third");
    expect(starts).toEqual([
      ["/first", 0],
      ["/first", 10_000],
      ["/second", 10_000],
      ["/third", 10_000],
    ]);
  });
});

describe("parseRetryAfter", () => {
  const now = Date.parse("2026-10-17T12:00:00Z");
  test("reads seconds and HTTP dates", () => {
    expect(parseRetryAfter("120", now)).toBe(120_000);
    expect(parseRetryAfter(" 0 ", now)).toBe(0);
    expect(parseRetryAfter("Sat, 17 Oct 2026 12:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("Sat, 17 Oct 2026 11:00:00 GMT", now)).toBe(0);
  });
  test("ignores missing or unreadable values", () => {
    expect(parseRetryAfter(null, now)).toBeUndefined();
    expect(parseRetryAfter("-5", now)).toBeUndefined();
    expect(parseRetryAfter("1.5", now)).toBeUndefined();
    expect(parseRetryAfter("soon", now)).toBeUndefined();
  });
});

describe("fetchJson and HttpError", () => {
  test("parses 2xx JSON and asks for JSON", async () => {
    let accept = null as string | null;
    const fake = async (input: string | URL | Request, init?: RequestInit) => {
      accept = new Headers(init?.headers).get("accept");
      return Response.json({ id: 1, input: String(input) });
    };
    expect(await fetchJson<object>(fake, "https://bi.example/a")).toEqual({
      id: 1,
      input: "https://bi.example/a",
    });
    expect(accept).toBe("application/json");
  });

  test("throws HttpError without the body, query string or user info", async () => {
    const fake = async () =>
      new Response('{"error":"bad token s3cret"}', { status: 403, statusText: "Forbidden" });
    const error = await fetchJson(fake, "https://user:pw@bi.example/api/x?api_key=s3cret#f").catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).message).toBe("GET https://bi.example/api/x → 403 Forbidden");
    expect((error as HttpError).status).toBe(403);
    expect(JSON.stringify(error)).not.toContain("s3cret");
  });

  test("a 2xx page that isn't JSON fails with its type and title, not a parse error", async () => {
    const fake = async () =>
      new Response("<html><head><title>Metabase Instance Suspended</title></head>s3cret</html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    const error = await fetchJson(fake, "https://bi.example/api/database?k=s3cret").catch(
      (e: unknown) => e as Error,
    );
    expect((error as Error).message).toBe(
      'GET https://bi.example/api/database returned 200 text/html, not JSON ("Metabase Instance Suspended")',
    );
  });
});
