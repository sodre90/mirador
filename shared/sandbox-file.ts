import { ENV_MOST, envNameProblem, isEnvValue, isImageName, sameImageSetup, sandboxSettingIn, SETUP_MOST, setupLinesOf, type EnvNameProblem, type SandboxSetting } from "./sandbox.ts";

/** The image a sandbox runs on, as its own setting or the workspace's mirador-sandbox.json describes it: its base image, null for the usual one, its setup and its variables. */
export type SandboxImage = Pick<SandboxSetting, "baseImage" | "setup" | "env">;

export const sameImage = (a: SandboxImage, b: SandboxImage) => a.baseImage === b.baseImage && sameImageSetup(a, b);

export const imageOfSetting = ({ baseImage, setup, env }: SandboxImage): SandboxImage => ({ baseImage, setup, env });

/** The most of mirador-sandbox.json read, in bytes. */
export const SANDBOX_FILE_MOST = 1024 * 1024;

/** Why mirador-sandbox.json describes no image: what it is, or the first of what it says that no sandbox can use. */
export type SandboxFileProblem =
  | { kind: "not-a-file" }
  | { kind: "too-big"; most: number }
  | { kind: "unreadable" }
  | { kind: "not-json" }
  | { kind: "not-an-object" }
  | { kind: "unknown-field"; field: string }
  | { kind: "base-image" }
  | { kind: "setup" }
  | { kind: "setup-too-long"; most: number }
  | { kind: "env" }
  | { kind: "variable"; name: string; problem: EnvNameProblem | "value" }
  | { kind: "too-many-variables"; most: number };

/** What mirador-sandbox.json says: the image it describes, or why it describes none. */
export type SandboxFileRead = { image: SandboxImage } | { problem: SandboxFileProblem };

const FIELDS = ["baseImage", "setup", "env"];

type Field<Value> = { value: Value } | { problem: SandboxFileProblem };

const isText = (value: unknown): value is string => typeof value === "string";

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function baseImageField(given: unknown): Field<string | null> {
  if (given === undefined || given === null) return { value: null };
  return isImageName(given) ? { value: given } : { problem: { kind: "base-image" } };
}

function setupField(given: unknown): Field<string[]> {
  if (given === undefined) return { value: [] };
  if (!Array.isArray(given) || !given.every(isText) || given.some((line) => line.includes("\0"))) return { problem: { kind: "setup" } };
  const setup = setupLinesOf(given);
  return setup.join("\n").length > SETUP_MOST ? { problem: { kind: "setup-too-long", most: SETUP_MOST } } : { value: setup };
}

function variableProblem([name, value]: [string, unknown]): SandboxFileProblem | null {
  const nameProblem = envNameProblem(name);
  if (nameProblem) return { kind: "variable", name, problem: nameProblem };
  return isEnvValue(value) ? null : { kind: "variable", name, problem: "value" };
}

function envField(given: unknown): Field<Record<string, string>> {
  if (given === undefined) return { value: {} };
  if (!isPlainObject(given)) return { problem: { kind: "env" } };
  const variables = Object.entries(given);
  const problem = variables.map(variableProblem).find((each) => each !== null);
  if (problem) return { problem };
  return variables.length > ENV_MOST ? { problem: { kind: "too-many-variables", most: ENV_MOST } } : { value: Object.fromEntries(variables) as Record<string, string> };
}

/**
 * What a mirador-sandbox.json's text describes, as strictly as the owner reads it: every field one it may have, its
 * base image an image's name, its setup commands no longer than a sandbox keeps and every variable one a setup may give;
 * blank lines around the commands and blanks after each are left out, as the dialog does. Nothing it says is dropped
 * quietly: what a sandbox can't use makes it describe no image at all.
 */
export function sandboxFileIn(text: string): SandboxFileRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: { kind: "not-json" } };
  }
  if (!isPlainObject(parsed)) return { problem: { kind: "not-an-object" } };
  const unknown = Object.keys(parsed).find((field) => !FIELDS.includes(field));
  if (unknown !== undefined) return { problem: { kind: "unknown-field", field: unknown } };
  const baseImage = baseImageField(parsed.baseImage);
  if ("problem" in baseImage) return baseImage;
  const setup = setupField(parsed.setup);
  if ("problem" in setup) return setup;
  const env = envField(parsed.env);
  if ("problem" in env) return env;
  return { image: { baseImage: baseImage.value, setup: setup.value, env: env.value } };
}

/**
 * What the owner said of the images a workspace's mirador-sandbox.json described: the one they last had built, which its
 * sandboxes and its rooms' run on while the file is there, null before the first; and the one they chose to keep that over.
 */
export interface SandboxFileAnswers {
  approved: SandboxImage | null;
  kept: SandboxImage | null;
}

/** An image as stored or sent. */
export const imageIn = (value: unknown): SandboxImage => imageOfSetting(sandboxSettingIn(value));

export function sandboxFileAnswersIn(value: unknown): SandboxFileAnswers {
  const named = isPlainObject(value) ? value : {};
  return { approved: isPlainObject(named.approved) ? imageIn(named.approved) : null, kept: isPlainObject(named.kept) ? imageIn(named.kept) : null };
}

/** A workspace's mirador-sandbox.json, as last looked at while it is there, where it is on this computer, and what the owner said of it. */
export interface SandboxImageFile extends SandboxFileAnswers {
  workspaceId: string;
  path: string;
  read: SandboxFileRead;
}

/** The image a sandbox runs on: the one its workspace's mirador-sandbox.json last had built, while the file is there, else its own setting's. */
export const imageInEffect = (own: SandboxImage, file: SandboxImageFile | undefined): SandboxImage => (file?.approved ? file.approved : imageOfSetting(own));

/**
 * The image the workspace's mirador-sandbox.json describes that waits for the owner to have it built for this sandbox:
 * one other than the sandbox runs on, which they didn't choose to keep that over; null for none.
 */
export function imageWaiting(own: SandboxImage, file: SandboxImageFile | undefined): SandboxImage | null {
  if (!file || !("image" in file.read)) return null;
  const { image } = file.read;
  if (file.kept && sameImage(file.kept, image)) return null;
  return sameImage(image, imageInEffect(own, file)) ? null : image;
}

export type SandboxFileAnswer = "build" | "keep";

export const isSandboxFileAnswer = (value: unknown): value is SandboxFileAnswer => value === "build" || value === "keep";
