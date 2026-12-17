import { useSyncExternalStore } from "react";
import type { InstalledApp } from "../shared/apps.ts";
import { connection } from "./connection.ts";
import { replyProblemText } from "./host-error.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { LineIcon } from "./LineIcon.tsx";
import { showNotice } from "./notices.ts";

/** The plugin whose app edits a workspace file beside the conversation; an Edit action opens it on the file. */
const EDITOR_APP = "editor";

let editorApp: InstalledApp | null = null;
const listeners = new Set<() => void>();

function receive(installedApps: InstalledApp[]) {
  const found = installedApps.find(({ name }) => name === EDITOR_APP) ?? null;
  const before = editorApp;
  if (before?.title === found?.title && before?.viewPath === found?.viewPath && before?.scope === found?.scope) return;
  editorApp = found;
  listeners.forEach((listener) => listener());
}

connection.onMessage((message) => {
  if (message.type === "snapshot" || message.type === "plugins.views") receive(message.installedApps);
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const useEditorApp = () => useSyncExternalStore(subscribe, () => editorApp);

/** Opens the file on the Editor app, beside the conversation; a refusal shows as a notice. */
async function editInEditor(conversationId: string, file: string) {
  try {
    const opened = await connection.sendAndAwait(
      (requestId) => ({ type: "app.open-file", requestId, conversationId, app: EDITOR_APP, file }),
      (message, requestId) => (message.type === "app.file-opened" && message.requestId === requestId ? message : undefined),
    );
    const problem = replyProblemText(opened);
    if (problem) showNotice(problem);
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error));
  }
}

/** A pencil that opens the file in the Editor app, shown while the Editor app is installed. */
export function EditInEditorButton({ conversationId, file, className }: { conversationId: string; file: string; className?: string }) {
  const editor = useEditorApp();
  if (!editor) return null;
  return (
    <button
      type="button"
      className={className ? `icon edit-in-editor ${className}` : "icon edit-in-editor"}
      aria-label={t.canvas.changes.edit}
      data-hint={hints.editInEditor}
      onClick={() => void editInEditor(conversationId, file)}
    >
      <LineIcon shape="pencil" />
    </button>
  );
}

/** An Edit link that opens the file in the Editor app, shown while the Editor app is installed. */
export function EditInEditorLink({ conversationId, file, className }: { conversationId: string; file: string; className?: string }) {
  const editor = useEditorApp();
  if (!editor) return null;
  return (
    <button
      type="button"
      className={className ? `link edit-in-editor-link ${className}` : "link edit-in-editor-link"}
      data-hint={hints.editInEditor}
      onClick={() => void editInEditor(conversationId, file)}
    >
      {t.canvas.changes.edit}
    </button>
  );
}
