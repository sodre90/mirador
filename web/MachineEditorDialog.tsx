import { useEffect, useRef, useState } from "react";
import { isValidSshHost, normalizeMachineEditor } from "../shared/editors.ts";
import type { Machine } from "../shared/model.ts";
import { connection } from "./connection.ts";
import { useClosesAsDialog } from "./desktop-close.ts";
import { t } from "./i18n/index.ts";
import { Modal } from "./Palette.tsx";

const words = t.shell.machines;

/** Configures how this computer opens files of a remote machine in a local editor over SSH or via a custom command. */
export function MachineEditorDialog({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const [sshHost, setSshHost] = useState(machine.editor?.sshHost ?? "");
  const [command, setCommand] = useState(machine.editor?.command ?? "");
  const wasFocused = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latestClose.current();
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => {
      window.removeEventListener("keydown", closeOnEscape, true);
      if (wasFocused.current?.isConnected) wasFocused.current.focus();
    };
  }, []);
  useClosesAsDialog(() => {
    onClose();
    return true;
  });

  const trimmedSsh = sshHost.trim();
  const trimmedCommand = command.trim();
  const invalidSsh = trimmedSsh !== "" && !isValidSshHost(trimmedSsh);
  const needsSshForPlaceholder = !invalidSsh && trimmedSsh === "" && trimmedCommand.includes("{ssh}");
  const validationProblem = invalidSsh ? t.problems.invalidSshHost(trimmedSsh) : needsSshForPlaceholder ? words.editorNeedsSshHost : null;

  const save = () => {
    if (validationProblem) return;
    const editor = normalizeMachineEditor({ sshHost, command });
    connection.send({ type: "machine.set-editor", machineId: machine.id, editor });
    onClose();
  };

  const clear = () => {
    connection.send({ type: "machine.set-editor", machineId: machine.id, editor: null });
    onClose();
  };

  return (
    <Modal label={words.editorLabel(machine.name)} className="machine-editor" onClose={onClose}>
      <h2>{words.editorLabel(machine.name)}</h2>
      <p className="hint">{words.editorAbout}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <label>
          {words.editorSshHost}
          <input
            autoFocus
            value={sshHost}
            placeholder={words.editorSshHostPlaceholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setSshHost(event.target.value)}
          />
        </label>
        <label>
          {words.editorCommand}
          <input
            className="mono"
            value={command}
            placeholder="code --remote ssh-remote+{ssh} --goto {file}:{line}"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setCommand(event.target.value)}
          />
        </label>
        <p className="hint">{words.editorCommandHint}</p>
        {validationProblem && (
          <p className="join-problem" role="alert">
            {validationProblem}
          </p>
        )}
        <div className="form-actions">
          {machine.editor && (
            <button type="button" className="link" onClick={clear}>
              {words.editorClear}
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="link" onClick={onClose}>
            {words.cancel}
          </button>
          <button type="submit" className="primary" disabled={validationProblem !== null}>
            {words.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}
