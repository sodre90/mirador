import { createHash } from "node:crypto";
import type { ImageSetup, SandboxOwner } from "../../shared/sandbox.ts";

export const SETUP_IMAGE_NAME = "mirador-sandbox-setup";

const HASH_LENGTH = 12;
const HASH = new RegExp(`^[0-9a-f]{${HASH_LENGTH}}$`);

/** The image an owner's setup makes, as it is built: its recipe, and its name, which tells another recipe or base apart. */
export interface SetupBuild {
  recipe: string;
  tag: string;
}

/** What the owner's images are named by: a tag's start, which no other owner's has. */
export const setupTagStartOf = ({ kind, id }: SandboxOwner) => `${kind}-${id}-`;

/**
 * A Containerfile line that sets a variable as the owner wrote it, but for the quotes and backslashes that would end or
 * change it; `$NAME` is the base image's variable, as in any Containerfile.
 */
const envLine = ([name, value]: [string, string]) => `ENV ${name}=${JSON.stringify(value)}`;

/**
 * The script runs as root, with no question a package manager may ask answered by anyone, its commands said as they run,
 * and stops at the first that fails. It is the recipe's own text: the build is given no files, so nothing of this computer
 * goes into a build that reaches the internet.
 */
const runLine = (setup: string[]) => `RUN ${JSON.stringify(["/bin/sh", "-eux", "-c", setup.join("\n")])}`;

/**
 * How the owner's setup makes their sandbox's image out of the base image the runtime knows it by, whose content is the
 * same for that name: its variables first, so the script has them too.
 */
export function setupBuildOf(owner: SandboxOwner, base: { image: string; content: string }, { setup, env }: ImageSetup): SetupBuild {
  const recipe = [
    `FROM ${base.image}`,
    "USER 0:0",
    "ARG DEBIAN_FRONTEND=noninteractive",
    ...Object.entries(env).map(envLine),
    ...(setup.length > 0 ? [runLine(setup)] : []),
  ].join("\n");
  const hash = createHash("sha256").update(`${base.content}\n${recipe}`).digest("hex").slice(0, HASH_LENGTH);
  return { recipe: `${recipe}\n`, tag: `${SETUP_IMAGE_NAME}:${setupTagStartOf(owner)}${hash}` };
}

/** Whether an image, by its name as the runtime lists it, is one the owner's setup built, other than the one kept. */
export const isOwnersOtherSetupImage = (name: string, owner: SandboxOwner, kept: string | null) => {
  const last = name.split("/").at(-1)!;
  const start = `${SETUP_IMAGE_NAME}:${setupTagStartOf(owner)}`;
  return last.startsWith(start) && HASH.test(last.slice(start.length)) && last !== kept;
};

/** Whose setup built an image, by its name as the runtime lists it; null for an image no setup built. */
export function ownerOfSetupImage(name: string): SandboxOwner | null {
  const last = name.split("/").at(-1)!;
  if (!last.startsWith(`${SETUP_IMAGE_NAME}:`)) return null;
  const named = /^(room|workspace)-(.+)-([0-9a-f]+)$/.exec(last.slice(SETUP_IMAGE_NAME.length + 1));
  if (!named || !HASH.test(named[3]!)) return null;
  return named[1] === "room" ? { kind: "room", id: named[2]! } : { kind: "workspace", id: named[2]! };
}

/** The last of what a failed build said, enough to tell which command failed and why. */
export const lastOfBuild = (output: string) =>
  output
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-15)
    .join("\n");
