/** Time as the kit sees it. Tests pass a fake clock, so retries and rate limits run instantly. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Resolves after `ms`; rejects with the signal's reason if it aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

/**
 * A clock whose time only moves when someone sleeps: `sleep(ms)` moves `now` to at least the
 * sleep's start plus `ms` and resolves on the next microtask, so concurrent sleeps overlap the way
 * real ones do. `slept` records every wait, for assertions.
 */
export class FakeClock implements Clock {
  readonly slept: number[] = [];

  constructor(private time = 0) {}

  now(): number {
    return this.time;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason;
    this.slept.push(ms);
    const end = this.time + Math.max(0, ms);
    await Promise.resolve();
    this.time = Math.max(this.time, end);
    if (signal?.aborted) throw signal.reason;
  }
}
