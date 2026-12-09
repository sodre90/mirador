/** How long the page's source has to stay unedited before the page is built again: a pull writes its files one by one. */
const SETTLE_MS = 1_000;

/**
 * Builds the page again once a run of edits to its source has settled, rather than from files a pull is still writing.
 * A page newer than the host it talks to can break, so once the host's own code changed too, the page the running host
 * goes with stays until the host restarts.
 */
export class PageRebuilds {
  private readonly edits = new Set<string>();
  private settling: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly on: { rebuild: () => void; hostRunsOlderCode: () => boolean },
    private readonly settleMs = SETTLE_MS,
  ) {}

  edited(path: string) {
    if (this.stopped) return;
    this.edits.add(path);
    clearTimeout(this.settling);
    this.settling = setTimeout(() => this.settled(), this.settleMs);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.settling);
    this.settling = undefined;
    this.edits.clear();
  }

  private settled() {
    const [first] = this.edits;
    const edited = this.edits.size === 1 ? first : `${first} and ${this.edits.size - 1} more`;
    this.edits.clear();
    if (this.on.hostRunsOlderCode()) return console.log(`${edited} changed; the page waits for the host to restart, as it runs older code`);
    console.log(`${edited} changed, so the page is built again`);
    this.on.rebuild();
  }
}
