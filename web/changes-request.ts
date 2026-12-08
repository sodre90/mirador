import type { HostProblem } from "../shared/host-problems.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { connection } from "./connection.ts";
import { hostErrorText } from "./host-error.ts";

/** A failed request, in the page's language, with the problem the host described when it did. */
export class ChangesProblem extends Error {
  constructor(
    message: string,
    readonly problem: HostProblem | undefined,
  ) {
    super(message);
  }
}

/** Asks the host about a conversation's changes, and fails with the host's own words when it answers `changes.failed`. */
export function changesRequest<T>(send: (requestId: string) => ClientMessage, picked: (message: ServerMessage) => T | undefined) {
  return connection.sendAndAwait(send, (message, requestId) => {
    if (message.type === "changes.failed" && message.requestId === requestId) throw new ChangesProblem(hostErrorText(message), message.problem);
    return "requestId" in message && message.requestId === requestId ? picked(message) : undefined;
  });
}
