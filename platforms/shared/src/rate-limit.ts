import { type Clock, SYSTEM_CLOCK } from "./clock.ts";

export interface RateLimit {
  /** Sustained requests per second. */
  ratePerSecond: number;
  /** Requests that may start back to back after an idle period. */
  burst: number;
  /** Requests in flight at once. */
  maxConcurrent: number;
}

export const DEFAULT_RATE_LIMIT: RateLimit = { ratePerSecond: 10, burst: 10, maxConcurrent: 4 };

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (reason: unknown) => void;
  signal: AbortSignal | undefined;
  onAbort: () => void;
}

/**
 * A token bucket plus a concurrency cap. Waiters are served first in, first out. `pauseFor`
 * holds everyone back, e.g. after a 429 with `Retry-After`.
 */
export class RateLimiter {
  private tokens: number;
  private refilledAt: number;
  private inFlight = 0;
  private pausedUntil = 0;
  private readonly queue: Waiter[] = [];
  private timerArmed = false;

  constructor(
    readonly limit: RateLimit = DEFAULT_RATE_LIMIT,
    private readonly clock: Clock = SYSTEM_CLOCK,
  ) {
    if (!(limit.ratePerSecond > 0) || !(limit.burst >= 1) || !(limit.maxConcurrent >= 1)) {
      throw new RangeError(
        "rate limit: ratePerSecond must be > 0, burst and maxConcurrent at least 1",
      );
    }
    this.tokens = limit.burst;
    this.refilledAt = clock.now();
  }

  /** Waits for a slot. Call the returned function exactly once when the request finishes. */
  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        signal,
        onAbort: () => {
          const i = this.queue.indexOf(waiter);
          if (i >= 0) this.queue.splice(i, 1);
          reject(signal?.reason);
        },
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      this.queue.push(waiter);
      this.pump();
    });
  }

  /** Lets no request start for `ms`. */
  pauseFor(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + ms);
  }

  private refill(now: number) {
    const elapsed = Math.max(0, now - this.refilledAt) / 1000;
    this.tokens = Math.min(this.limit.burst, this.tokens + elapsed * this.limit.ratePerSecond);
    this.refilledAt = now;
  }

  private pump() {
    while (this.queue.length > 0) {
      if (this.inFlight >= this.limit.maxConcurrent) return; // a release pumps again
      const now = this.clock.now();
      this.refill(now);
      const wait = Math.max(
        this.pausedUntil - now,
        this.tokens >= 1 ? 0 : ((1 - this.tokens) / this.limit.ratePerSecond) * 1000,
      );
      if (wait > 0) {
        if (!this.timerArmed) {
          this.timerArmed = true;
          void this.clock.sleep(wait).then(() => {
            this.timerArmed = false;
            this.pump();
          });
        }
        return;
      }
      const waiter = this.queue.shift() as Waiter;
      waiter.signal?.removeEventListener("abort", waiter.onAbort);
      this.tokens -= 1;
      this.inFlight += 1;
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        this.inFlight -= 1;
        this.pump();
      });
    }
  }
}

/** Wraps a fetch so every request first takes a slot from `limiter`. */
export function limitFetch(fetchFn: typeof fetch, limiter: RateLimiter): typeof fetch {
  const limited = async (input: string | URL | Request, init?: RequestInit) => {
    const release = await limiter.acquire(init?.signal ?? undefined);
    try {
      return await fetchFn(input, init);
    } finally {
      release();
    }
  };
  return limited as typeof fetch;
}
