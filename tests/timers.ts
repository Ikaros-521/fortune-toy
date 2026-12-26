/** Shared test helpers: a manual timer queue with a virtual clock, and a way to let microtasks drain. */

export interface ManualTimers {
  timers: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
  /** Every delay ever requested, in order. */
  delays: number[];
  /** Jobs still waiting. */
  pending: number;
  /** Virtual time elapsed through `advance` / `run`. */
  now: number;
  /** Runs every waiting job now, whatever its deadline (existing tests rely on this). */
  run(): void;
  /** Moves the clock forward and runs only the jobs that fall due inside the window. */
  advance(ms: number): void;
}

export function manualTimers(): ManualTimers {
  let handle = 0;
  let now = 0;
  const jobs = new Map<number, { fn: () => void; ms: number; at: number }>();
  const delays: number[] = [];
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number): number => {
        delays.push(ms);
        jobs.set(++handle, { fn, ms, at: now + ms });
        return handle;
      },
      clearTimeout: (h: unknown): void => {
        jobs.delete(h as number);
      },
    },
    delays,
    get pending(): number {
      return jobs.size;
    },
    get now(): number {
      return now;
    },
    run(): void {
      const due = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at);
      for (const [id, job] of due) {
        jobs.delete(id);
        now = job.at;
        job.fn();
      }
    },
    advance(ms: number): void {
      const until = now + ms;
      // Jobs run in their own time order; whatever they arm starts from where the clock lands.
      const due = [...jobs.entries()].filter(([, job]) => job.at <= until).sort((a, b) => a[1].at - b[1].at);
      for (const [id, job] of due) {
        jobs.delete(id);
        now = job.at;
        job.fn();
      }
      now = until;
    },
  };
}

/** Lets queued promise callbacks run to completion. Pass a clock to also run every waiting job. */
export async function settle(t?: ManualTimers, rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    t?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Lets a rate-spaced platform call through its gap and waits for the result to settle. */
export async function through(t: ManualTimers, ms = 300): Promise<void> {
  await settle();
  t.advance(ms);
  await settle();
}
