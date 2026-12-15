/**
 * Runs the work for a key one at a time. A call while it runs waits for one more run, which starts once that one ends
 * and which every call made meanwhile shares: each caller gets an answer worked out after it asked, and a burst of
 * calls costs two runs instead of one each.
 */
export class CoalescedRuns<T> {
  private readonly running = new Map<string, Promise<T>>();
  private readonly queued = new Map<string, Promise<T>>();

  run(key: string, work: () => Promise<T>): Promise<T> {
    const alreadyQueued = this.queued.get(key);
    if (alreadyQueued) return alreadyQueued;
    const current = this.running.get(key);
    if (!current) return this.start(key, work);
    const next = current
      .catch(() => {})
      .then(() => {
        this.queued.delete(key);
        return this.start(key, work);
      });
    this.queued.set(key, next);
    return next;
  }

  private start(key: string, work: () => Promise<T>): Promise<T> {
    const started = work().finally(() => {
      if (this.running.get(key) === started) this.running.delete(key);
    });
    this.running.set(key, started);
    return started;
  }
}
