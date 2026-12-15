import type { UpdatableHarness } from "../shared/agent-updates.ts";
import type { HarnessId } from "../shared/model.ts";
import { versionOf } from "./acp/claude-program.ts";

export interface NewerAgent {
  installed: string;
  latest: string;
}

const CHECK_TIMEOUT_MS = 10_000;
const LATEST_KEPT_FOR_MS = 6 * 60 * 60_000;
const UNANSWERED_KEPT_FOR_MS = 10 * 60_000;

const VERSION = /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?![\w.])/;

/** The first release version in what a program or a feed says: `2.1.335 (Claude Code)`, `codex-cli 0.170.0`, `opencode v2.4.3`, `1.10.0`. */
export const versionSaidIn = (said: unknown) => (typeof said === "string" ? (VERSION.exec(said)?.[1] ?? null) : null);

type Answer = Record<string, unknown> | null | undefined;

/** Where in each feed's answer the newest release's version is. */
const versionInFeed: Record<UpdatableHarness, (answer: Answer) => unknown> = {
  claude: (answer) => answer?.version,
  codex: (answer) => answer?.version,
  opencode: (answer) => answer?.tag_name,
  pi: (answer) => answer?.version,
  antigravity: (answer) => ((answer?.latest as Answer)?.cli as Answer)?.version,
};

/** Each agent's own way of keeping its update check off the network, which Mirador's check honours too. */
const offlineVariables: Record<UpdatableHarness, string[]> = {
  claude: ["DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"],
  codex: [],
  opencode: ["OPENCODE_DISABLE_AUTOUPDATE"],
  pi: ["PI_OFFLINE", "PI_SKIP_VERSION_CHECK"],
  antigravity: [],
};

const staysOffline = (harness: UpdatableHarness, environment: Record<string, string>) => offlineVariables[harness].some((name) => Boolean(environment[name]));

/** The version the agent's program says it is; Claude Code's through the check that ends a wrapper's stuck run. */
export async function installedAgentVersion(harness: HarnessId, program: string, environment: Record<string, string>): Promise<string | null> {
  if (harness === "claude") return versionSaidIn(await versionOf(program, CHECK_TIMEOUT_MS));
  try {
    const child = Bun.spawn([program, "--version"], { env: environment, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: CHECK_TIMEOUT_MS });
    const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return exitCode === 0 ? versionSaidIn(output) : null;
  } catch {
    return null;
  }
}

async function announcedVersion(harness: UpdatableHarness, feedUrl: string): Promise<string | null> {
  try {
    const response = await fetch(feedUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!response.ok) return null;
    return versionSaidIn(versionInFeed[harness]((await response.json()) as Answer));
  } catch {
    return null;
  }
}

/**
 * The newest release of each agent, as the feed its own updater follows announces it, kept for hours: opencode's is
 * GitHub's, which answers few unsigned requests an hour. A feed that did not answer is asked again sooner.
 */
export class AgentReleases {
  private readonly answers = new Map<UpdatableHarness, { version: Promise<string | null>; keptUntil: number }>();

  constructor(
    private readonly feedUrls: Partial<Record<UpdatableHarness, string>>,
    private readonly now = Date.now,
  ) {}

  latest(harness: UpdatableHarness): Promise<string | null> {
    const feedUrl = this.feedUrls[harness];
    if (!feedUrl) return Promise.resolve(null);
    const kept = this.answers.get(harness);
    if (kept && kept.keptUntil > this.now()) return kept.version;
    const answer = { version: announcedVersion(harness, feedUrl), keptUntil: Infinity };
    this.answers.set(harness, answer);
    void answer.version.then((version) => (answer.keptUntil = this.now() + (version ? LATEST_KEPT_FOR_MS : UNANSWERED_KEPT_FOR_MS)));
    return answer.version;
  }

  /** The release out that is newer than `installed`; none is asked for where the agent keeps itself offline. */
  async newerThan(harness: UpdatableHarness, installed: string | null, environment: Record<string, string>): Promise<string | null> {
    if (!installed || staysOffline(harness, environment)) return null;
    const latest = await this.latest(harness);
    return latest && Bun.semver.order(latest, installed) > 0 ? latest : null;
  }

  /** The agent's program at its version, and the newer release out, if any. The program is asked first, so an agent that is not installed costs no request. */
  async newer(harness: UpdatableHarness, program: string, environment: Record<string, string>): Promise<NewerAgent | null> {
    if (!this.feedUrls[harness] || staysOffline(harness, environment)) return null;
    const installed = await installedAgentVersion(harness, program, environment);
    const latest = await this.newerThan(harness, installed, environment);
    return installed && latest ? { installed, latest } : null;
  }
}
