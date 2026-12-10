import { isNewerVersion, type NewerVersion } from "../../../shared/newer-version.ts";

const CHECK_EVERY_MILLISECONDS = 6 * 60 * 60 * 1000;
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
  private timer?: ReturnType<typeof setInterval>;
  private looking: Promise<void> = Promise.resolve();

  constructor(
    private readonly ports: SelfUpdatePorts,
    private readonly changed: (offer: UpdateOffer | null) => void,
  ) {}

  start() {
    void this.look();
    this.timer = setInterval(() => void this.look(), CHECK_EVERY_MILLISECONDS);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** One look at a time, so a slow download can't end after a later look and bring back what it dropped. */
  look() {
    this.looking = this.looking.then(() => this.lookOnce()).catch(() => {});
    return this.looking;
  }

  /** The host looks when it starts, so after a restart of the host alone it can find a release before this app does. */
  lookFor(newerVersion: NewerVersion | null) {
    if (newerVersion?.kind !== "release" || this.offer?.version === newerVersion.version) return this.looking;
    return this.look();
  }

  /** Electrobun tells, at the next start, that the swap into this build failed; the app then runs the build it had. */
  failedToInstall(hash: string) {
    this.ports.discard(hash);
    this.ports.skipped.add(hash);
    if (this.offer?.hash === hash) this.show(refused(this.offer));
  }

  async install() {
    if (this.offer?.stage !== "ready") return;
    const offer = this.offer;
    if (await this.passesItsCheck(offer)) await this.ports.install();
  }

  private async lookOnce() {
    const { ports } = this;
    // A check that could not reach the latest release tells nothing new, so what it offered stays, a downloaded update too.
    const build = await ports.published().catch(() => undefined);
    if (build === undefined) return;
    if (!build || !isNewerVersion(build.version, ports.currentVersion)) return this.show(null);
    if (ports.skipped.has(build.hash)) return this.show(refused(build));
    if (this.offer?.hash === build.hash && this.offer.stage === "ready") return;
    const blockedBy = ports.blockedBy();
    if (blockedBy) return this.show({ ...build, stage: "blocked", blockedBy });
    this.show({ ...build, stage: "downloading" });
    if (!(await this.downloaded(build))) return this.show(null);
    if (await this.passesItsCheck(build)) this.show({ ...build, stage: "ready" });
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

  /** A refused build is never offered again; one whose check could not finish is fetched and checked again at the next look. */
  private async passesItsCheck(build: PublishedBuild) {
    const verdict = await this.ports.verify(build).catch((error): Verdict => ({ kind: "unchecked", why: messageOf(error) }));
    if (verdict.kind === "trusted") return true;
    this.ports.discard(build.hash);
    if (verdict.kind === "refused") {
      this.ports.skipped.add(build.hash);
      this.ports.note(`Mirador refused the update to ${build.version} (${build.hash}): ${verdict.why}`);
      this.show(refused(build));
    } else {
      this.ports.note(`Mirador could not check the update to ${build.version} (${build.hash}), and checks it again at the next look: ${verdict.why}`);
      this.show(null);
    }
    return false;
  }

  private show(offer: UpdateOffer | null) {
    if (JSON.stringify(offer) === JSON.stringify(this.offer)) return;
    this.offer = offer;
    this.changed(offer);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const refused = ({ version, hash }: PublishedBuild): UpdateOffer => ({ version, hash, stage: "blocked", blockedBy: REFUSED });
