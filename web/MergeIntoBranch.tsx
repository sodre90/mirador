import { useEffect, useState } from "react";
import type { Landable, Landed } from "../shared/changes.ts";
import { resolveConflictsRequest, squashMessageOf } from "./changes.ts";
import { ChangesProblem, changesRequest } from "./changes-request.ts";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { Modal } from "./Palette.tsx";
import { useTypingAidAttributes } from "./typing-aids.ts";

const words = t.canvas.changes.merge;

const land = (conversationId: string, squashInto: string | undefined) =>
  changesRequest(
    (requestId) => ({ type: "changes.land", requestId, conversationId, squashInto }),
    (message) => (message.type === "changes.landed" ? message.landed : undefined),
  );

const removeWorktree = (conversationId: string) =>
  changesRequest(
    (requestId) => ({ type: "changes.remove-worktree", requestId, conversationId }),
    (message) => (message.type === "changes.worktree-removed" ? true : undefined),
  );

export const mergedText = ({ branch, revision, subjects, rebased }: Landed) => (rebased ? words.mergedAfterRebase : words.merged)(subjects.length, branch, revision);

type Conflicts = Extract<ChangesProblem["problem"], { code: "landing-conflicts" }>;

const conflictsIn = (error: unknown): Conflicts | null => (error instanceof ChangesProblem && error.problem?.code === "landing-conflicts" ? error.problem : null);

interface MergeChoiceProps {
  landable: Landable & { branch: string };
  conversationId: string;
  onClose: () => void;
  onMerged: (landed: Landed) => void;
}

/** Asks how the worktree's commits go onto the branch: as they are or as one commit, the way the workspace merged last chosen to begin with. */
function MergeChoice({ landable, conversationId, onClose, onMerged }: MergeChoiceProps) {
  const { branch, subjects } = landable;
  const canSquash = subjects.length > 1;
  const [squashes, setSquashes] = useState(canSquash && landable.squashedLast);
  const [message, setMessage] = useState(() => squashMessageOf(subjects));
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflicts | null>(null);
  const typingAidAttributes = useTypingAidAttributes();
  const canMerge = !working && (!squashes || message.trim() !== "");

  const merge = () => {
    if (!canMerge) return;
    setWorking(true);
    setProblem(null);
    setConflicts(null);
    land(conversationId, squashes ? message : undefined)
      .then(onMerged)
      .catch((error) => {
        setProblem(error instanceof Error ? error.message : String(error));
        setConflicts(conflictsIn(error));
        setWorking(false);
      });
  };
  const askAgent = () => {
    if (!conflicts) return;
    if (!connection.send({ type: "conversation.prompt", conversationId, text: resolveConflictsRequest(conflicts.branch, conflicts.paths), imageIds: [], afterTurn: true })) return;
    onClose();
  };

  return (
    <>
      <p className="hint">
        {words.commitsToMerge(subjects.length)}
        {landable.behind > 0 && ` ${words.rebasedFirst(branch, landable.behind)}`}
      </p>
      <ul className="merge-commits" aria-label={words.commitsToMerge(subjects.length)}>
        {subjects.map((subject, index) => (
          <li key={index}>{subject}</li>
        ))}
      </ul>
      {canSquash && (
        <fieldset className="merge-how">
          <legend>{words.how}</legend>
          <label>
            <input type="radio" name="merge-how" checked={!squashes} onChange={() => setSquashes(false)} />
            {words.keep(subjects.length)}
          </label>
          <label>
            <input type="radio" name="merge-how" checked={squashes} onChange={() => setSquashes(true)} />
            {words.squash}
          </label>
        </fieldset>
      )}
      {squashes && (
        <label className="commit-message">
          {words.squashMessage}
          <textarea rows={4} {...typingAidAttributes} value={message} onChange={(event) => setMessage(event.target.value)} />
        </label>
      )}
      {landable.hooksOff && <p className="hint">{t.canvas.changes.hooksOffWhileSandboxed}</p>}
      {problem && (
        <p className="commit-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="link" onClick={onClose}>
          {words.cancel}
        </button>
        {conflicts && (
          <button type="button" data-hint={hints.mergeAskAgent} onClick={askAgent}>
            {words.askAgent}
          </button>
        )}
        <button type="button" className="primary" data-hint={hints.changesMerge} disabled={!canMerge} onClick={merge}>
          {working ? words.merging : words.confirm}
        </button>
      </div>
    </>
  );
}

/** Once the commits are on the branch, the worktree and its branch have done their work, and can go. */
function RemoveWorktreeOffer({ landed, uncommittedFiles, conversationId, onKeep, onRemoved }: { landed: Landed; uncommittedFiles: number; conversationId: string; onKeep: () => void; onRemoved: () => void }) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = () => {
    setWorking(true);
    setProblem(null);
    removeWorktree(conversationId)
      .then(onRemoved)
      .catch((error) => {
        setProblem(error instanceof Error ? error.message : String(error));
        setWorking(false);
      });
  };
  return (
    <>
      <p className="merge-done" role="status">
        {mergedText(landed)}
      </p>
      <p className="hint">
        {words.removeOffer(landed.branch)}
        {uncommittedFiles > 0 && ` ${words.removeLosesUncommitted(uncommittedFiles)}`}
      </p>
      {problem && (
        <p className="commit-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="link" onClick={onKeep}>
          {words.keepWorktree}
        </button>
        <button type="button" className={uncommittedFiles > 0 ? "danger" : "primary"} disabled={working} onClick={remove}>
          {working ? words.removing : words.removeWorktree}
        </button>
      </div>
    </>
  );
}

/**
 * Brings a worktree conversation's commits onto the branch its project folder has checked out, as they are or squashed
 * into one, then offers to remove the worktree and its branch. `onDone` gets what to say in Changes once it closes.
 */
export function MergeIntoBranchDialog({ landable, conversationId, onClose, onChanged, onDone }: Omit<MergeChoiceProps, "onMerged"> & { onChanged: () => void; onDone: (note: string) => void }) {
  const [landed, setLanded] = useState<Landed | null>(null);
  const close = landed ? () => onDone(mergedText(landed)) : onClose;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  });

  return (
    <Modal label={words.title(landable.branch)} className="commit-changes merge-into-branch" onClose={close}>
      <h2>{words.title(landable.branch)}</h2>
      {landed ? (
        <RemoveWorktreeOffer
          landed={landed}
          uncommittedFiles={landable.uncommittedFiles}
          conversationId={conversationId}
          onKeep={close}
          onRemoved={() => onDone(`${mergedText(landed)} ${words.removed}`)}
        />
      ) : (
        <MergeChoice
          landable={landable}
          conversationId={conversationId}
          onClose={onClose}
          onMerged={(merged) => {
            setLanded(merged);
            onChanged();
          }}
        />
      )}
    </Modal>
  );
}
