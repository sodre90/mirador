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
