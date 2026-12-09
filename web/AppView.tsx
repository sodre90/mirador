import { useEffect, useMemo, useRef, useState } from "react";
import {
  appFilesUrl,
  appFileUrl,
  appGitChangedUrl,
  appGitFileUrl,
  appGitRefsUrl,
  appKey,
  appMediaGrantUrl,
  appOpenUrl,
  appPromptText,
  appSelectionFrom,
  MAX_APP_PROMPT_IMAGES,
  type AppChange,
  type AppDocumentState,
  type AppGitRefs,
  type AppMediaGrant,
  type AppStorageItems,
  type AppWorkspaceFiles,
  type InstalledApp,
  type OpenApp,
} from "../shared/apps.ts";
import {
  appAnswerFailedMessage,
  appAnswerMessage,
  appFileFailedMessage,
  appFileMessage,
  appStateMessage,
  appViewPage,
  type CanvasFrameMessage,
} from "../shared/canvas-document.ts";
import { AppHistory } from "./AppHistory.tsx";
import { useEnterWhileBusy } from "./busy-sending.ts";
import { CanvasFrame } from "./Canvas.tsx";
import { connection, type ConnectionStatus } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { uploadImage } from "./pasted-images.ts";
import { usePaneFullscreen } from "./Workspace.tsx";

const SENT_NOTE_MS = 8000;
const AGENT_CHANGE_NOTE_MS = 6000;

/** How many views of each open document the page shows, kept conversations' hidden canvases included. */
const viewsShowing = new Map<string, number>();

/**
 * The page gets a document while any of its views shows it, and again after it reconnects. Each view subscribes, for the
 * host to send it the app's storage, but only the last one to go unsubscribes.
 */
function useAppSubscribed(openApp: OpenApp) {
  const { workspaceId, app, documentId } = openApp;
  const [status, setStatus] = useState<ConnectionStatus>(connection.status);
  useEffect(() => connection.onStatus(setStatus), []);
  useEffect(() => {
    if (status !== "open") return;
    viewsShowing.set(documentId, (viewsShowing.get(documentId) ?? 0) + 1);
    connection.send({ type: "app.subscribe", workspaceId, app, documentId });
    return () => {
      const left = viewsShowing.get(documentId)! - 1;
      if (left) return void viewsShowing.set(documentId, left);
      viewsShowing.delete(documentId);
      connection.send({ type: "app.unsubscribe", workspaceId, app, documentId });
    };
  }, [status, workspaceId, app, documentId]);
}

/**
 * The app's storage in the workspace as the host sends it after this view mounts, for the view's page to start with. A
 * later change reaches the next page: the page that made it holds it already.
 */
function useStorageAtLoad(openApp: OpenApp) {
  const [atLoad, setAtLoad] = useState<{ key: string; items: AppStorageItems } | null>(null);
  const key = appKey(openApp);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type === "app.storage" && appKey(message) === key) setAtLoad((known) => (known?.key === key ? known : { key, items: message.items }));
      }),
    [key],
  );
  return atLoad?.key === key ? atLoad.items : null;
}

/** The pictures a view sends with the user's words, or why they can't go. */
function picturesFrom(images: unknown): Blob[] {
  const pictures = Array.isArray(images) ? images : [];
  if (!pictures.every((picture) => picture instanceof Blob && picture.type.startsWith("image/"))) throw new Error("Only images can go with a message.");
  if (pictures.length > MAX_APP_PROMPT_IMAGES) throw new Error(`A message can carry at most ${MAX_APP_PROMPT_IMAGES} images.`);
  return pictures;
}

/** Sends what the user wrote in the view, with its pictures, to the conversation's agent (or the room when `onPrompt` is given), and says for a while that it went. */
function useAppPrompt(openApp: OpenApp, conversationId: string, selected: () => string | null, onPrompt?: (text: string, images: unknown) => void) {
  const enterWhileBusy = useEnterWhileBusy();
  const [sentAt, setSentAt] = useState<number | null>(null);
  useEffect(() => {
    if (sentAt === null) return;
    const timer = setTimeout(() => setSentAt(null), SENT_NOTE_MS);
    return () => clearTimeout(timer);
  }, [sentAt]);
  const prompt = async (text: unknown, images: unknown) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("There is nothing to send.");
    if (onPrompt) {
      onPrompt(text, images);
      setSentAt(Date.now());
      return;
    }
    const imageIds = await Promise.all(picturesFrom(images).map((picture) => uploadImage(conversationId, picture)));
    const message = { type: "conversation.prompt", conversationId, text: appPromptText(openApp, text, selected()), imageIds, afterTurn: enterWhileBusy === "after-turn" } as const;
    if (!connection.send(message)) throw new Error("Mirador is not connected.");
    setSentAt(Date.now());
  };
  return { prompt, sent: sentAt !== null };
}

/**
 * The change an agent has just made to the document, for a while after it reaches this view: the change a document
 * arrives with was made before anyone looked, and a change of the user's own ends the note.
 */
function useAgentChangeJustMade(documentState: AppDocumentState | undefined) {
  const [justMade, setJustMade] = useState<AppChange | null>(null);
  const seen = useRef<{ documentId: string; seq: number } | null>(null);
  useEffect(() => {
    if (!documentState) return;
    const { documentId, lastChange } = documentState;
    const before = seen.current;
    seen.current = { documentId, seq: lastChange?.seq ?? 0 };
    if (before?.documentId !== documentId) return setJustMade(null);
    if (before.seq !== seen.current.seq) setJustMade(lastChange?.author.kind === "agent" ? lastChange : null);
  }, [documentState]);
  useEffect(() => {
    if (justMade === null) return;
    const timer = setTimeout(() => setJustMade(null), AGENT_CHANGE_NOTE_MS);
    return () => clearTimeout(timer);
  }, [justMade]);
  return justMade;
}

/** The host's answer, or its reason for refusing. */
async function answered(response: Response) {
  if (!response.ok) throw new Error((await response.text()) || `Mirador answered ${response.status}.`);
  return response;
}

/** The bytes of a file the view asked for, or the host's reason it can't be had. */
async function fileForView(openApp: OpenApp, path: string) {
  const response = await answered(await fetch(appFileUrl(openApp, path)));
  return { bytes: await response.arrayBuffer(), type: response.headers.get("content-type") ?? "" };
}

/** The address on the canvas assets the view streams a file from. */
async function mediaUrlForView(openApp: OpenApp, path: string, assetsOrigin: string) {
  const grant: AppMediaGrant = await (await answered(await fetch(appMediaGrantUrl(openApp, path), { method: "POST" }))).json();
  return `${assetsOrigin}${grant.path}`;
}

const gitRefsForView = async (openApp: OpenApp): Promise<AppGitRefs | null> => (await answered(await fetch(appGitRefsUrl(openApp)))).json();

const changedSinceForView = async (openApp: OpenApp, ref: string): Promise<string[]> => (await answered(await fetch(appGitChangedUrl(openApp, ref)))).json();

/** The bytes of a file of the workspace at a git ref, or null when the host says it isn't there at that ref. */
async function gitFileForView(openApp: OpenApp, ref: string, path: string) {
  const response = await fetch(appGitFileUrl(openApp, ref, path));
  if (response.status === 404 && response.headers.has("X-Mirador-Absent")) return null;
  return { bytes: await (await answered(response)).arrayBuffer(), type: response.headers.get("content-type") ?? "" };
}

const workspaceFilesForView = async (openApp: OpenApp): Promise<AppWorkspaceFiles> => (await answered(await fetch(appFilesUrl(openApp)))).json();

/** Moves this conversation's document of the app to another file of its workspace, which no other conversation follows. */
async function openFromView(openApp: OpenApp, file: unknown) {
  if (typeof file !== "string") throw new Error("Give the file's path relative to the workspace.");
  await answered(await fetch(appOpenUrl(openApp, file), { method: "POST" }));
}

/** An app's view, live: its page loads once and every change to the document reaches it as a message. */
export function AppView({
  openApp,
  installed,
  documentState,
  assetsOrigin,
  conversationId,
  canAct = true,
  canRunTasks = true,
  canOpenFile = true,
  onPrompt,
}: {
  openApp: OpenApp;
  installed: InstalledApp;
  documentState: AppDocumentState | undefined;
  assetsOrigin: string;
  conversationId: string;
  /** Whether the viewer may apply edits, save UI storage, or send prompts from the app; false for room guests. */
  canAct?: boolean;
  /** Whether the viewer may start or stop host app tasks; true for the owner and room approvers. */
  canRunTasks?: boolean;
  /** Whether the viewer may switch which workspace file the app is open on; owner-only in rooms. */
  canOpenFile?: boolean;
  /** In a room, routes prompts from the app view through the room timeline. */
  onPrompt?: (text: string, images: unknown) => void;
}) {
  const storageAtLoad = useStorageAtLoad(openApp);
  useAppSubscribed(openApp);
  const selection = useRef<string | null>(null);
  const { prompt, sent } = useAppPrompt(openApp, conversationId, () => selection.current, onPrompt);
  const agentChange = useAgentChangeJustMade(documentState);
  const fullscreen = usePaneFullscreen("canvas");
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(documentState);
  latest.current = documentState;
  const frameId = `app:${openApp.workspaceId}/${openApp.app}`;
  const viewUrl = `${assetsOrigin}${installed.viewPath}`;
  const page = useMemo(() => storageAtLoad && appViewPage(viewUrl, frameId, storageAtLoad), [viewUrl, frameId, storageAtLoad]);
  const postState = () => latest.current && frame.current?.contentWindow?.postMessage(appStateMessage(latest.current), "*");

  useEffect(postState, [documentState]);

  const sendFile = async (requestId: string, path: string) => {
    const answerTo = frame.current?.contentWindow;
    try {
      const { bytes, type } = await fileForView(openApp, path);
      answerTo?.postMessage(appFileMessage(requestId, bytes, type), "*", [bytes]);
    } catch (error) {
      answerTo?.postMessage(appFileFailedMessage(requestId, error instanceof Error ? error.message : String(error)), "*");
    }
  };

  const sendFileAt = async (requestId: string, ref: string, path: string) => {
    const answerTo = frame.current?.contentWindow;
    try {
      const file = await gitFileForView(openApp, ref, path);
      if (file === null) answerTo?.postMessage(appAnswerMessage(requestId, null), "*");
      else answerTo?.postMessage(appFileMessage(requestId, file.bytes, file.type), "*", [file.bytes]);
    } catch (error) {
      answerTo?.postMessage(appFileFailedMessage(requestId, error instanceof Error ? error.message : String(error)), "*");
    }
  };

  const answer = async (requestId: string, answering: () => Promise<unknown>) => {
    const answerTo = frame.current?.contentWindow;
    try {
      answerTo?.postMessage(appAnswerMessage(requestId, (await answering()) ?? null), "*");
    } catch (error) {
      answerTo?.postMessage(appAnswerFailedMessage(requestId, error instanceof Error ? error.message : String(error)), "*");
    }
  };

  const { workspaceId, app, documentId } = openApp;
  const tellsAgentTheSelection = canAct && !onPrompt;
  const select = (reported: unknown) => {
    selection.current = appSelectionFrom(reported);
    if (tellsAgentTheSelection) connection.send({ type: "app.select", conversationId: openApp.conversationId, app, documentId, selection: selection.current });
  };
  useEffect(() => () => select(null), [openApp.conversationId, app, documentId]);
  const received = (message: CanvasFrameMessage) => {
    if (message.kind === "app-ready") {
      // A page that has just loaded has nothing selected until it says so.
      select(null);
      postState();
    }
    if (message.kind === "app-select") select(message.selection);
    if (message.kind === "app-apply" && canAct) connection.send({ type: "app.apply", workspaceId, app, documentId, op: message.op });
    if (message.kind === "app-prompt" && typeof message.requestId === "string") {
      void answer(message.requestId, async () => {
        if (!canAct) throw new Error("Only room members can act on this app.");
        await prompt(message.text, message.images);
      });
    }
    if (message.kind === "app-read-file" && typeof message.path === "string" && typeof message.requestId === "string") void sendFile(message.requestId, message.path);
    if (message.kind === "app-media-url" && typeof message.path === "string" && typeof message.requestId === "string") {
      const { path } = message;
      void answer(message.requestId, () => mediaUrlForView(openApp, path, assetsOrigin));
    }
    if (message.kind === "app-list-files" && typeof message.requestId === "string") void answer(message.requestId, () => workspaceFilesForView(openApp));
    if (message.kind === "app-git-refs" && typeof message.requestId === "string") void answer(message.requestId, () => gitRefsForView(openApp));
    // A ref or path that isn't text goes to the host as text, which refuses it, so the view hears why rather than waiting.
    if (message.kind === "app-git-file" && typeof message.requestId === "string") void sendFileAt(message.requestId, String(message.ref ?? ""), String(message.path ?? ""));
    if (message.kind === "app-git-changed" && typeof message.requestId === "string") {
      const ref = String(message.ref ?? "");
      void answer(message.requestId, () => changedSinceForView(openApp, ref));
    }
    if (message.kind === "app-open" && typeof message.requestId === "string") {
      void answer(message.requestId, async () => {
        if (!canOpenFile) throw new Error("Only the room owner can open another file.");
        await openFromView(openApp, message.file);
      });
    }
    if (message.kind === "app-run" && typeof message.task === "string" && canRunTasks) connection.send({ type: "app.run", workspaceId, app, documentId, task: message.task });
    if (message.kind === "app-stop-task" && canRunTasks) connection.send({ type: "app.stop-task", workspaceId, app, documentId });
    if (message.kind === "app-storage-set" && typeof message.key === "string" && (typeof message.value === "string" || message.value === null) && canAct) {
      connection.send({ type: "app.storage-set", workspaceId, app, key: message.key, value: message.value });
    }
  };

  return (
    <div className="app-view">
      {documentState?.problem && (
        <p className="app-problem">
          {documentState.fileProblem === "gone"
            ? t.shell.appView.fileGone(openApp.file)
            : documentState.fileProblem === "unreadable"
              ? t.shell.appView.fileUnreadable(openApp.file)
              : t.shell.appView.cannotRead(openApp.file, documentState.problem)}
        </p>
      )}
      {page && <CanvasFrame frameId={frameId} html={page} assetsOrigin={assetsOrigin} className="app" frameRef={frame} onMessage={received} />}
      <AppHistory
        changes={documentState?.history ?? []}
        canAct={canAct}
        onUndo={() => connection.send({ type: "app.undo", workspaceId, app, documentId })}
        onRedo={() => connection.send({ type: "app.redo", workspaceId, app, documentId })}
      />
      {agentChange && (
        <div className="app-agent-change" role="status">
          {t.shell.appView.agentChanged(agentChange.summary)}
        </div>
      )}
      {sent && (
        <div className="app-sent" role="status">
          {t.shell.appView.sent}
          {fullscreen?.isFullscreen && (
            <button type="button" className="link" onClick={() => fullscreen.setFullscreen(false)}>
              {t.shell.appView.showChat}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
