import { describe, expect, test } from "bun:test";
import { FakeClock } from "./clock.ts";
import { limitFetch, RateLimiter } from "./rate-limit.ts";

describe("RateLimiter", () => {
  test("lets a burst through, then paces at the sustained rate", async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ ratePerSecond: 2, burst: 3, maxConcurrent: 100 }, clock);
    const starts: number[] = [];
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        const release = await limiter.acquire();
        starts.push(clock.now());
        release();
      }),
    );
    expect(starts).toEqual([0, 0, 0, 500, 1000, 1500]);
  });

  test("caps concurrency and serves waiters first in, first out", async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ ratePerSecond: 1000, burst: 1000, maxConcurrent: 2 }, clock);
    const order: string[] = [];
    let inFlight = 0;
    let peak = 0;
    await Promise.all(
      ["a", "b", "c", "d", "e"].map(async (name) => {
        const release = await limiter.acquire();
        order.push(name);
        inFlight++;
        peak = Math.max(peak, inFlight);
        await clock.sleep(10);
        inFlight--;
        release();
      }),
    );
    expect(peak).toBe(2);
    expect(order).toEqual(["a", "b", "c", "d", "e"]);
  });

  test("pauseFor holds every waiter back", async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter(undefined, clock);
    limiter.pauseFor(5000);
    const starts = await Promise.all(
      [1, 2].map(async () => {
        const release = await limiter.acquire();
        release();
        return clock.now();
      }),
    );
    expect(starts).toEqual([5000, 5000]);
  });

  test("an aborted waiter leaves the queue", async () => {
    const clock = new FakeClock(0);
    const limiter = new RateLimiter({ ratePerSecond: 1, burst: 1, maxConcurrent: 1 }, clock);
    const first = await limiter.acquire();
    const controller = new AbortController();
    const waiting = limiter.acquire(controller.signal);
    controller.abort(new Error("stop"));
    await expect(waiting).rejects.toThrow("stop");
    const next = limiter.acquire();
    first();
    (await next)();
  });

  test("a release called twice frees one slot", async () => {
    const limiter = new RateLimiter({ ratePerSecond: 1000, burst: 1000, maxConcurrent: 1 });
    const release = await limiter.acquire();
    release();
    release();
    const a = await limiter.acquire();
    let second = false;
    const b = limiter.acquire().then((r) => {
      second = true;
      return r;
    });
    await Promise.resolve();
    expect(second).toBe(false);
    a();
    (await b)();
  });

  test("rejects nonsense limits", () => {
    expect(() => new RateLimiter({ ratePerSecond: 0, burst: 1, maxConcurrent: 1 })).toThrow();
    expect(() => new RateLimiter({ ratePerSecond: 1, burst: 0, maxConcurrent: 1 })).toThrow();
  });
});

test("limitFetch holds a slot for each request", async () => {
  const limiter = new RateLimiter({ ratePerSecond: 1000, burst: 1000, maxConcurrent: 1 });
  let inFlight = 0;
  let peak = 0;
  const fake = (async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await Bun.sleep(1);
    inFlight--;
    return new Response("ok");
  }) as unknown as typeof fetch;
  const limited = limitFetch(fake, limiter);
  await Promise.all([limited("https://a.example"), limited("https://a.example")]);
  expect(peak).toBe(1);
});
