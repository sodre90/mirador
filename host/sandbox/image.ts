import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { SandboxSetup } from "../../shared/sandbox.ts";
import { lastLineOf, type ContainerCli } from "./container-cli.ts";
import { lastOfBuild, type SetupBuild } from "./image-setup.ts";
import type { OwnBase } from "./vm-launcher.ts";

export const BASE_RECIPE = join(import.meta.dir, "base.Containerfile");

export const BASE_IMAGE_NAME = "mirador-sandbox-base";

/** The PATH of Debian's images, which Mirador's base keeps. */
export const DEFAULT_BASE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** The kernel download on the service's first start takes about a minute; the image build a few. */
const SERVICE_START_TIMEOUT_MS = 10 * 60_000;
export const BUILD_TIMEOUT_MS = 30 * 60_000;

/** Mirador's base image, by its recipe: another recipe is another image. */
export async function defaultBaseTag() {
  const hash = createHash("sha256").update(await readFile(BASE_RECIPE, "utf8")).digest("hex").slice(0, 10);
  return `${BASE_IMAGE_NAME}:${hash}`;
}

/** Whether an image of this name, as a runtime lists it, `localhost/…` on Podman, is a base Mirador built, of any recipe. */
export const isMiradorsBase = (name: string) => name.split("/").at(-1)!.startsWith(`${BASE_IMAGE_NAME}:`);

/**
 * The step a build is on, as BuildKit says it, `#7 [stage 3/6] RUN …`, for `container build --progress plain` and
 * `docker build`; or `podman build`, `[1/2] STEP 3/6: RUN …`; or Docker's legacy builder, `Step 3/6 : RUN …`.
 */
export function buildStepIn(line: string): SandboxSetup["step"] | null {
  const match = /^#\d+ \[(?:[^\]\s]+ )?(\d+)\/(\d+)\]/.exec(line) ?? /^(?:\[\d+\/\d+\] )?STEP (\d+)\/(\d+): /.exec(line) ?? /^Step (\d+)\/(\d+) : /.exec(line);
  return match ? { at: Number(match[1]), of: Number(match[2]) } : null;
}

/** The image each of the recipe's stages builds on, as its FROM lines name it. */
export const baseImageOf = (recipe: string) => /^FROM\s+(\S+)/m.exec(recipe)?.[1] ?? null;

/** The images `container image list --format json` lists, `[{ reference, descriptor, fullSize }]`, by their references. */
export function imageReferencesIn(listed: string): Set<string> {
  try {
    const images = JSON.parse(listed) as { reference?: unknown }[];
    return new Set(images.flatMap(({ reference }) => (typeof reference === "string" ? [reference] : [])));
  } catch {
    return new Set();
  }
}

export const listImages = async (cli: ContainerCli) => imageReferencesIn((await cli.run(["image", "list", "--format", "json"])).output);

export class SetupFailed extends Error {}

/** The build of the image an owner's setup makes failed: the last of what it said. */
export class SetupBuildFailed extends Error {}

/**
 * Builds the image an owner's setup makes, with its recipe written to a folder of its own and an empty one as the build's
 * context, by the runtime's build command for that file, context and name; throws SetupBuildFailed with the last of what
 * the build said where it fails.
 */
export async function buildSetupImage(build: SetupBuild, run: (recipeFile: string, emptyContext: string) => Promise<{ exitCode: number; output: string }>) {
  const folder = await mkdtemp(join(tmpdir(), "mirador-setup-"));
  try {
    const recipeFile = join(folder, "Containerfile");
    const emptyContext = join(folder, "context");
    await writeFile(recipeFile, build.recipe);
    await mkdir(emptyContext);
    const built = await run(recipeFile, emptyContext);
    if (built.exitCode !== 0) throw new SetupBuildFailed(lastOfBuild(built.output) || `exit ${built.exitCode}`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The owner's base image could be neither pulled nor found here: what the pull said last. */
export class BaseNotPulled extends Error {}

export const PULL_TIMEOUT_MS = 30 * 60_000;

/**
 * The owner's base image, pulled afresh, unless it names its digest and is here already, and else the one here, where the
 * pull fails, as it does offline or for an image built here. Throws BaseNotPulled where there is none here.
 */
export async function pulledOrHere(name: string, pull: () => Promise<{ exitCode: number; output: string }>, here: () => Promise<OwnBase | null>): Promise<OwnBase> {
  const pinned = name.includes("@");
  const pinnedHere = pinned ? await here() : null;
  if (pinnedHere) return pinnedHere;
  const pulled = await pull();
  const found = await here();
  if (!found) throw new BaseNotPulled(lastLineOf(pulled.output) || `exit ${pulled.exitCode}`);
  return found;
}

export const mustRun = async (cli: ContainerCli, args: string[], options?: Parameters<ContainerCli["run"]>[1]) => {
  const result = await cli.run(args, options);
  if (result.exitCode !== 0) throw new SetupFailed(`${basename(cli.program)} ${args.slice(0, 2).join(" ")}: ${lastLineOf(result.output) || `exit ${result.exitCode}`}`);
  return result.output;
};

/** The container service runs, started with the kernel it downloads the first time, where it was not running. */
export async function startService(cli: ContainerCli, progress: (setup: SandboxSetup) => void) {
  if ((await cli.run(["system", "status"])).exitCode === 0) return;
  progress({ stage: "starting-service" });
  await mustRun(cli, ["system", "start", "--enable-kernel-install", "--timeout", "300"], { timeoutMs: SERVICE_START_TIMEOUT_MS });
}

/** Whether the service runs now, asked without starting it. */
export const serviceRuns = async (cli: ContainerCli) => (await cli.run(["system", "status"])).exitCode === 0;

/** Whether the builder runs now: `container builder status --format json` lists it as running, and says so in words when it isn't. */
export async function builderRuns(cli: ContainerCli) {
  const { output } = await cli.run(["builder", "status", "--format", "json"]);
  try {
    return (JSON.parse(output) as { status?: unknown }[]).some(({ status }) => status === "running");
  } catch {
    return false;
  }
}

const ANSI_ESCAPE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g;
const BUILD_OUTPUT_LINES = 50;
const BUILD_OUTPUT_LINE_MOST = 400;
const BUILD_OUTPUT_THROTTLE_MS = 200;

/** A line a container build printed, stripped of terminal escapes and capped for display; null when blank. */
export function buildOutputLine(line: string): string | null {
  const cleaned = line.replace(ANSI_ESCAPE, "").replace(CONTROL_CHARS, "").trimEnd();
  if (cleaned.trim() === "") return null;
  return cleaned.length > BUILD_OUTPUT_LINE_MOST ? `${cleaned.slice(0, BUILD_OUTPUT_LINE_MOST - 1)}…` : cleaned;
}

/**
 * Tracks a build's step and rolling output tail, reporting progress immediately on each step change or first line and
 * throttling noisy output in between. Stop it when the build ends so a delayed flush never lands on the next stage.
 */
export function buildProgress(progress: (setup: SandboxSetup) => void, throttleMs = BUILD_OUTPUT_THROTTLE_MS) {
  let step: SandboxSetup["step"] | undefined;
  const output: string[] = [];
  let lastSent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const send = () => {
    if (stopped) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    lastSent = Date.now();
    progress({
      stage: "building-image",
      ...(step ? { step } : {}),
      ...(output.length > 0 ? { output: [...output] } : {}),
    });
  };

  const onLine = (line: string) => {
    if (stopped) return;
    const nextStep = buildStepIn(line);
    const stepChanged = nextStep != null && (step?.at !== nextStep.at || step?.of !== nextStep.of);
    if (nextStep != null) step = nextStep;

    const wasEmpty = output.length === 0;
    const cleaned = buildOutputLine(line);
    if (cleaned !== null) {
      output.push(cleaned);
      if (output.length > BUILD_OUTPUT_LINES) output.shift();
    }

    if (!stepChanged && cleaned === null) return;
    const elapsed = Date.now() - lastSent;
    if (stepChanged || wasEmpty || throttleMs <= 0 || elapsed >= throttleMs) {
      send();
    } else if (timer === null) {
      timer = setTimeout(send, throttleMs - elapsed);
    }
  };

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return { onLine, stop };
}

/**
 * Builds Mirador's base image on this Mac from its recipe, with an empty folder as the build's context, then removes the
 * builder it started, the image it builds on where the build pulled it, and the bases of other recipes built before. A
 * builder that ran before is left as it was, and so is every other image, pulled meanwhile too, as an owner's base image
 * may be. The builder's own image stays: `container` keeps it out of its image list, as its own.
 */
export async function buildImage(cli: ContainerCli, tag: string, progress: (setup: SandboxSetup) => void) {
  progress({ stage: "building-image" });
  const base = baseImageOf(await readFile(BASE_RECIPE, "utf8"));
  const baseWasThere = base !== null && (await listImages(cli)).has(base);
  const emptyContext = await mkdtemp(join(tmpdir(), "mirador-image-"));
  const tracker = buildProgress(progress);
  try {
    await withBuilder(
      cli,
      () => mustRun(cli, appleBuildArguments(BASE_RECIPE, tag, emptyContext), { timeoutMs: BUILD_TIMEOUT_MS, onLine: tracker.onLine }),
      tracker.onLine,
    );
  } finally {
    tracker.stop();
    await rm(emptyContext, { recursive: true, force: true });
    if (base !== null && !baseWasThere) await cli.run(["image", "delete", base]);
  }
  await removeOtherBases(cli, tag);
}

/** Builds the image an owner's setup makes on this Mac, as Mirador's base is built, but for removing any image after. */
export async function buildAppleSetupImage(cli: ContainerCli, build: SetupBuild, progress: (setup: SandboxSetup) => void) {
  progress({ stage: "building-image" });
  const tracker = buildProgress(progress);
  try {
    await withBuilder(
      cli,
      () =>
        buildSetupImage(build, (recipeFile, emptyContext) =>
          cli.run(appleBuildArguments(recipeFile, build.tag, emptyContext), { timeoutMs: BUILD_TIMEOUT_MS, onLine: tracker.onLine }),
        ),
      tracker.onLine,
    );
  } finally {
    tracker.stop();
  }
}

const appleBuildArguments = (recipeFile: string, tag: string, context: string) => ["build", "--platform", "linux/arm64", "--progress", "plain", "-f", recipeFile, "-t", tag, context];

/** Runs a build with the builder running: started for it where it was not, then removed, and left as it was where it ran before. */
async function withBuilder<T>(cli: ContainerCli, build: () => Promise<T>, onLine?: (line: string) => void) {
  const builderRanBefore = await builderRuns(cli);
  try {
    if (!builderRanBefore) await mustRun(cli, ["builder", "start"], { timeoutMs: SERVICE_START_TIMEOUT_MS, onLine });
    return await build();
  } finally {
    if (!builderRanBefore) await removeBuilder(cli);
  }
}

async function removeBuilder(cli: ContainerCli) {
  await cli.run(["builder", "stop"]);
  await cli.run(["builder", "delete"]);
}

async function removeOtherBases(cli: ContainerCli, kept: string) {
  const others = [...(await listImages(cli))].filter((name) => isMiradorsBase(name) && !name.endsWith(kept));
  if (others.length > 0) await cli.run(["image", "delete", ...others]);
}

export const imageExists = async (cli: ContainerCli, tag: string) => (await cli.run(["image", "inspect", tag])).exitCode === 0;
