import { isNewerVersion, type NewerVersion } from "../../../shared/newer-version.ts";

const CHECK_EVERY_MILLISECONDS = 6 * 60 * 60 * 1000;
const RETRY_UNCHECKED_MILLISECONDS = 10 * 60 * 1000;
/** Exponential backoff multipliers for retrying an unchecked download; after these, wait for the 6-hour check. */
const RETRY_UNCHECKED_MULTIPLIERS = [1, 3, 6] as const;
const REFUSED = "Mirador could not install it";

/** A build published on the latest release, other than the one running. */
export interface PublishedBuild {
  version: string;
  hash: string;
}

/**
 * What checking a downloaded build found. Only a build at fault is refused, and never offered again; a check that could
 * not finish, as tar or codesign failed or the disk was full, says nothing about the build and runs again at the next look.
 */
export type Verdict = { kind: "trusted" } | { kind: "refused"; why: string } | { kind: "unchecked"; why: string };

/** What trying to install a ready update did. */
export type InstallOutcome = { kind: "installed" } | { kind: "not-ready" } | { kind: "refused"; why: string } | { kind: "unchecked"; why: string };

/** A newer Mirador the app is downloading, can restart into, or found but cannot install, and why. */
export type UpdateOffer = PublishedBuild & ({ stage: "downloading" } | { stage: "ready" } | { stage: "blocked"; blockedBy: string });

export interface SelfUpdatePorts {
  currentVersion: string;
  /** The latest release's build when it differs from this one; null when it doesn't, or nobody could tell. */
  published(): Promise<PublishedBuild | null>;
  /** Why the app cannot replace itself where it is, such as a folder it may not write; null when it can. */
  blockedBy(): string | null;
  /** Downloads it next to the running build's archive, from which a patch makes it when the release has one. */
  download(build: PublishedBuild): Promise<void>;
  /** Whether the downloaded app is signed as this one is; the app's maker vouches for nothing more than that. */
  verify(build: PublishedBuild): Promise<Verdict>;
  /** Deletes the download, but not the running build's archive: later patches apply to that. */
  discard(hash: string): void;
  /** Builds never to offer again, as they were refused or failed to install. */
  skipped: { has(hash: string): boolean; add(hash: string): void };
  install(): Promise<void>;
  /** Why a build was refused, or could not be fetched or checked, for the desktop log; the page only says it can't install it. */
  note(message: string): void;
}

/** Looks for a newer release at start and every few hours, downloads it quietly and offers it once it is trusted. */
export class SelfUpdate {
  offer: UpdateOffer | null = null;
  private started = false;
  private timer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private uncheckedHash: string | null = null;
  private uncheckedRetries = 0;
  private needsFreshDownload = false;
  private looking: Promise<void> = Promise.resolve();

  constructor(
    private readonly ports: SelfUpdatePorts,
    private readonly changed: (offer: UpdateOffer | null) => void,
    private readonly retryUncheckedAfterMs = RETRY_UNCHECKED_MILLISECONDS,
  ) {}

  start() {
    this.started = true;
    void this.look();
    this.timer = setInterval(() => void this.look(), CHECK_EVERY_MILLISECONDS);
  }

  stop() {
    this.started = false;
    clearInterval(this.timer);
    this.clearRetry();
  }

  /** One look at a time, so a slow download can't end after a later look and bring back what it dropped. */
  look() {
    this.resetRetries();
    return this.queueLook();
  }

  private queueLook() {
    this.looking = this.looking.then(() => this.lookOnce()).catch(() => {});
    return this.looking;
  }

  /** The host looks when it starts, so after a restart of the host alone it can find a release before this app does. */
  lookFor(newerVersion: NewerVersion | null) {
    if (newerVersion?.kind !== "release" || (this.offer?.version === newerVersion.version && !this.needsFreshDownload)) return this.looking;
    return this.look();
  }

  /** Electrobun tells, at the next start, that the swap into this build failed; the app then runs the build it had. */
  failedToInstall(hash: string) {
    this.ports.discard(hash);
    this.ports.skipped.add(hash);
    if (this.offer?.hash === hash) this.show(refused(this.offer));
  }

  /** Serialized with `look()` so a background look or retry cannot discard the prepared update mid-install. */
  install(): Promise<InstallOutcome> {
    const run = this.looking.then(() => this.installOnce());
    this.looking = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async installOnce(): Promise<InstallOutcome> {
    if (this.offer?.stage !== "ready") return { kind: "not-ready" };
    const offer = this.offer;
    const verdict = await this.verify(offer);
    if (verdict.kind === "trusted") {
      this.needsFreshDownload = false;
      this.resetRetries();
      await this.ports.install();
      return { kind: "installed" };
    }
    if (verdict.kind === "refused") {
      this.needsFreshDownload = false;
      this.resetRetries();
      this.refuse(offer, verdict.why);
      return verdict;
    }
    // Keep the ready offer so a transient codesign/tar hiccup doesn't hide Restart for hours,
    // while flagging a fresh download on the next look in case the archive itself vanished.
    this.needsFreshDownload = true;
    this.ports.note(`Mirador could not check the update to ${offer.version} (${offer.hash}) before installing: ${verdict.why}`);
    this.retrySooner(offer.hash);
    return verdict;
  }

  private async lookOnce() {
    const { ports } = this;
    // A check that could not reach the latest release tells nothing new, so what it offered stays, a downloaded update too.
    const build = await ports.published().catch(() => undefined);
    if (build === undefined) return;
    if (!build || !isNewerVersion(build.version, ports.currentVersion)) {
      this.needsFreshDownload = false;
      this.resetRetries();
      return this.show(null);
    }
    if (ports.skipped.has(build.hash)) return this.show(refused(build));
    if (this.offer?.hash === build.hash && this.offer.stage === "ready" && !this.needsFreshDownload) return;
    const blockedBy = ports.blockedBy();
    if (blockedBy) return this.show({ ...build, stage: "blocked", blockedBy });
    const freshDownload = this.needsFreshDownload;
    this.needsFreshDownload = false;
    if (freshDownload) ports.discard(build.hash);
    this.show({ ...build, stage: "downloading" });
    if (!(await this.downloaded(build))) return this.show(null);
    if (await this.checkDownloaded(build)) this.show({ ...build, stage: "ready" });
  }

  private downloaded(build: PublishedBuild) {
    return this.ports.download(build).then(
      () => true,
      (error) => {
        this.ports.note(`Mirador could not download the update to ${build.version}: ${messageOf(error)}`);
        return false;
      },
    );
  }

  private verify(build: PublishedBuild): Promise<Verdict> {
    return this.ports.verify(build).catch((error): Verdict => ({ kind: "unchecked", why: messageOf(error) }));
  }

  private refuse(build: PublishedBuild, why: string) {
    this.ports.discard(build.hash);
    this.ports.skipped.add(build.hash);
    this.ports.note(`Mirador refused the update to ${build.version} (${build.hash}): ${why}`);
    this.show(refused(build));
  }

  /** A refused build is never offered again; one whose check could not finish is fetched and checked again at the next look. */
  private async checkDownloaded(build: PublishedBuild) {
    const verdict = await this.verify(build);
    if (verdict.kind === "trusted") {
      this.resetRetries();
      return true;
    }
    if (verdict.kind === "refused") {
      this.resetRetries();
      this.refuse(build, verdict.why);
    } else {
      this.ports.discard(build.hash);
      this.ports.note(`Mirador could not check the update to ${build.version} (${build.hash}), and checks it again at the next look: ${verdict.why}`);
      this.show(null);
      this.retrySooner(build.hash);
    }
    return false;
  }

  private retrySooner(hash: string) {
    if (!this.started) return;
    this.clearRetry();
    if (this.uncheckedHash !== hash) {
      this.uncheckedHash = hash;
      this.uncheckedRetries = 0;
    }
    const multiplier = RETRY_UNCHECKED_MULTIPLIERS[this.uncheckedRetries];
    if (multiplier === undefined) return;
    this.uncheckedRetries += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.queueLook();
    }, this.retryUncheckedAfterMs * multiplier);
    this.retryTimer.unref?.();
  }

  private resetRetries() {
    this.clearRetry();
    this.uncheckedHash = null;
    this.uncheckedRetries = 0;
  }

  private clearRetry() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private show(offer: UpdateOffer | null) {
    if (JSON.stringify(offer) === JSON.stringify(this.offer)) return;
    this.offer = offer;
    this.changed(offer);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const refused = ({ version, hash }: PublishedBuild): UpdateOffer => ({ version, hash, stage: "blocked", blockedBy: REFUSED });
