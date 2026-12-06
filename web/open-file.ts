import { namesThisComputer } from "../shared/this-computer.ts";
import { connection } from "./connection.ts";

/**
 * Follows a file link: the host opens the file there, or hands it to this page to show when the page is on another
 * computer. Behind a proxy the host may take the page for one of its own computer, so the page says when its address is not.
 */
export function openFile(conversationId: string, path: string, { ownerAgreed }: { ownerAgreed?: true } = {}) {
  const addressedElsewhere = !namesThisComputer(location.hostname);
  connection.send({ type: "files.open", conversationId, path, ...(ownerAgreed && { ownerAgreed }), ...(addressedElsewhere && { addressedElsewhere }) });
}

/**
 * Opens a workspace or agent-edited file at `line` in the editor: on the host's own computer when this page runs there,
 * or handed back to the viewing computer's Mirador / canvas line viewer when this page runs elsewhere.
 */
export function openInEditor(conversationId: string, path: string, line: number) {
  const addressedElsewhere = !namesThisComputer(location.hostname);
  connection.send({ type: "changes.open-in-editor", conversationId, path, line, ...(addressedElsewhere && { addressedElsewhere }) });
}
