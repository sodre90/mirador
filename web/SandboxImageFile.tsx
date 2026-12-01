import { useEffect, useState } from "react";
import { ENV_VALUE_MOST, envText, SANDBOX_FILE, sandboxFileText, type SandboxOwner } from "../shared/sandbox.ts";
import { imageInEffect, imageWaiting, sameImage, type SandboxFileAnswer, type SandboxFileProblem, type SandboxImage, type SandboxImageFile } from "../shared/sandbox-file.ts";
import { DiffView } from "./Chat.tsx";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { StartsAfreshWarning } from "./RoomAgentSetup.tsx";
import { MeaningMark } from "./RoomSection.tsx";
import { conversationsStartingAfresh, type SandboxesState } from "./sandbox-starts-afresh.ts";
import { withHomeAsTilde } from "./workspace-folder.ts";

const words = t.rooms.sandbox.imageFile;
const baseImageWords = t.rooms.sandbox.baseImage;
const setupWords = t.rooms.sandbox.imageSetup;

/**
 * What a sandbox that is on has of its workspace's mirador-sandbox.json: the file, the image the sandbox runs on, the
 * one the file describes that waits for the owner, and how many conversations building that starts afresh.
 */
export interface ImageFileOfSandbox {
  file: SandboxImageFile;
  running: SandboxImage;
  waiting: SandboxImage | null;
  buildStartsAfresh: number;
  keptStartsAfresh?: number;
}

/** The conversations with an agent's session in the sandboxes of the file's workspace and its rooms that an image built from it would run on another. */
const startingAfreshOnBuild = (state: SandboxesState, file: SandboxImageFile, image: SandboxImage) =>
  conversationsStartingAfresh(state, (own, workspaceId) => workspaceId === file.workspaceId && !sameImage(imageInEffect(own, file), image));

/** The image the file describes that the owner chose not to build, while the sandbox runs on another. */
const keptImageIn = (file: SandboxImageFile, running: SandboxImage) =>
  "image" in file.read && file.kept && sameImage(file.kept, file.read.image) && !sameImage(file.read.image, running) ? file.read.image : null;

export function imageFileOfSandbox(state: SandboxesState, owner: SandboxOwner): ImageFileOfSandbox | null {
  const room = owner.kind === "room" ? state.rooms.find(({ id }) => id === owner.id) : undefined;
  const own = owner.kind === "room" ? room?.sandbox : state.workspaces.find(({ id }) => id === owner.id)?.sandbox;
  const workspaceId = owner.kind === "room" ? room?.workspaceId : owner.id;
  const file = state.sandboxImageFiles.find((each) => each.workspaceId === workspaceId);
  const active =
    own?.on === true ||
    (owner.kind === "workspace" &&
      own !== undefined &&
      state.conversations.some(({ workspaceId: w, roomId, inSandbox }) => w === owner.id && roomId === undefined && inSandbox === true));
  if (!file || !own || !active) return null;
  const running = imageInEffect(own, file);
  const waiting = imageWaiting(own, file);
  const kept = keptImageIn(file, running);
  return {
    file,
    running,
    waiting,
    buildStartsAfresh: waiting ? startingAfreshOnBuild(state, file, waiting) : 0,
    keptStartsAfresh: kept ? startingAfreshOnBuild(state, file, kept) : 0,
  };
}

const answerImageFile = (workspaceId: string, image: SandboxImage, answer: SandboxFileAnswer) => connection.send({ type: "sandbox.answer-image-file", workspaceId, image, answer });

function problemText(problem: SandboxFileProblem) {
  switch (problem.kind) {
    case "not-a-file":
      return words.problems.notAFile;
    case "too-big":
      return words.problems.tooBig(problem.most / 1024);
    case "unreadable":
      return words.problems.unreadable;
    case "not-json":
      return words.problems.notJson;
    case "not-an-object":
      return words.problems.notAnObject;
    case "unknown-field":
      return words.problems.unknownField(problem.field);
    case "base-image":
      return words.problems.baseImage;
    case "setup":
      return words.problems.setup;
    case "setup-too-long":
      return words.problems.setupTooLong(problem.most);
    case "env":
      return words.problems.env;
    case "variable":
      if (problem.problem === "not-a-name") return words.problems.notAVariable(problem.name);
      return problem.problem === "set-by-sandbox" ? words.problems.setBySandbox(problem.name) : words.problems.notAValue(problem.name, ENV_VALUE_MOST);
    case "too-many-variables":
      return words.problems.tooManyVariables(problem.most);
  }
}

/**
 * That the workspace's mirador-sandbox.json describes an image other than the sandbox runs on: what building it would
 * change, as the file would read for each, and Build, which starts the conversations at work in it afresh, or Keep the
 * current image.
 */
export function ImageFileChangedCard({ of }: { of: ImageFileOfSandbox | null }) {
  if (!of?.waiting) return null;
  const { file, running, waiting, buildStartsAfresh } = of;
  return (
    <section className="room-held sandbox-file-changed" aria-label={words.changed}>
      <div className="room-held-head">
        <span className="room-held-title">{words.changed}</span>
      </div>
      <DiffView path={SANDBOX_FILE} oldText={sandboxFileText(running)} newText={sandboxFileText(waiting)} />
      <p className="room-held-kept">
        {words.waitsForYou}
        {buildStartsAfresh > 0 && ` ${words.buildStartsAfresh(buildStartsAfresh)}`}
      </p>
      <div className="permission-options">
        <button type="button" className="option-allow_once" onClick={() => answerImageFile(file.workspaceId, waiting, "build")}>
          {words.build}
        </button>
        <button type="button" onClick={() => answerImageFile(file.workspaceId, waiting, "keep")}>
          {words.keep}
        </button>
      </div>
    </section>
  );
}

/**
 * In a sandbox's settings, in the place of its image's fields: the workspace's mirador-sandbox.json that sets it up, why
 * it can't be used where it can't, the image the sandbox runs on, read only, and what waits for the owner.
 */
export function ImageFileField({ of, homeDir, defaultBaseImage }: { of: ImageFileOfSandbox; homeDir: string; defaultBaseImage: string | null }) {
  const { file, running } = of;
  const kept = keptImageIn(file, running);
  const keptStartsAfresh = of.keptStartsAfresh ?? 0;
  const keptKey = kept ? sandboxFileText(kept) : null;
  const [confirmingBuild, setConfirmingBuild] = useState(false);

  useEffect(() => {
    setConfirmingBuild(false);
  }, [keptKey]);

  const buildKept = () => {
    if (!kept) return;
    if (keptStartsAfresh > 0) setConfirmingBuild(true);
    else answerImageFile(file.workspaceId, kept, "build");
  };

  return (
    <div className="sandbox-image-file">
      <div className="sandbox-field-heading">
        <p className="sandbox-image-file-path">{words.setBy(withHomeAsTilde(file.path, homeDir))}</p>
        <MeaningMark of={SANDBOX_FILE} text={words.hint} />
      </div>
      {"problem" in file.read && (
        <p className="sandbox-image-file-problem" role="alert">
          {words.cantUse(SANDBOX_FILE)} {problemText(file.read.problem)}
        </p>
      )}
      <p className="sandbox-image-file-runs-on">{words.runsOn}</p>
      <dl className="sandbox-image-file-image">
        <dt>{baseImageWords.label}</dt>
        <dd>{running.baseImage ?? (defaultBaseImage === null ? baseImageWords.placeholder : baseImageWords.fromSettings(defaultBaseImage))}</dd>
        <dt>{setupWords.label}</dt>
        <dd>{running.setup.length > 0 ? <pre>{running.setup.join("\n")}</pre> : words.none}</dd>
        <dt>{setupWords.variablesLabel}</dt>
        <dd>{Object.keys(running.env).length > 0 ? <pre>{envText(running.env)}</pre> : words.none}</dd>
      </dl>
      {kept && (
        <>
          <p className="sandbox-image-file-kept">
            {words.kept}{" "}
            <button type="button" className="link" disabled={confirmingBuild} onClick={buildKept}>
              {words.buildIt}
            </button>
          </p>
          {confirmingBuild && (
            <StartsAfreshWarning
              text={words.buildStartsAfresh(keptStartsAfresh)}
              onConfirm={() => {
                setConfirmingBuild(false);
                answerImageFile(file.workspaceId, kept, "build");
              }}
              onKeep={() => setConfirmingBuild(false)}
            />
          )}
        </>
      )}
      <ImageFileChangedCard of={of} />
    </div>
  );
}
