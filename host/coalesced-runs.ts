interface Run<T> {
  done: Promise<T>;
  startedAt: number;
}

/** How long calls wait for a run at work before starting their own, so one that never ends holds back no one for good. */
export const LONGEST_WAIT_FOR_A_RUN_MS = 30_000;

/**
 * Runs the work for a key one at a time. A call while it runs waits for one more run, which starts once that one ends
 * and which every call made meanwhile shares: each caller gets an answer worked out after it asked, and a burst of
 * calls costs two runs instead of one each. A run still at work `longestWaitMs` after it started is waited for no longer.
 */
export class CoalescedRuns<T> {
  private readonly running = new Map<string, Run<T>>();
  private readonly queued = new Map<string, Promise<T>>();

  constructor(private readonly longestWaitMs = LONGEST_WAIT_FOR_A_RUN_MS) {}

  run(key: string, work: () => Promise<T>): Promise<T> {
    const alreadyQueued = this.queued.get(key);
    if (alreadyQueued) return alreadyQueued;
    const current = this.running.get(key);
    if (!current) return this.start(key, work);
    const next = this.endOrLongestWait(current).then(() => {
      this.queued.delete(key);
      return this.start(key, work);
    });
    this.queued.set(key, next);
    return next;
  }

  private endOrLongestWait(run: Run<T>): Promise<void> {
    return new Promise((resolve) => {
      const waitedLongEnough = setTimeout(resolve, Math.max(0, run.startedAt + this.longestWaitMs - Date.now()));
      run.done
        .catch(() => {})
        .then(() => {
          clearTimeout(waitedLongEnough);
          resolve();
        });
    });
  }

  private start(key: string, work: () => Promise<T>): Promise<T> {
    const done = work().finally(() => {
      if (this.running.get(key) === run) this.running.delete(key);
    });
    const run = { done, startedAt: Date.now() };
    this.running.set(key, run);
    return done;
  }
}
