import type { CanvasWindowSyncMessage } from "../../../shared/canvas-window.ts";

export interface MainWindowOfCanvas {
  isOpen: () => boolean;
  open: () => void;
  deliver: (message: CanvasWindowSyncMessage) => void;
}

/** News or replies that only an open main window cares about, never a reason to reopen a closed one. */
const tellsOfItself = ({ kind }: CanvasWindowSyncMessage) =>
  kind === "hello" || kind === "bye" || kind === "owner-bye" || kind === "dock" || kind === "add-to-composer-result" || kind === "open-workspace-result";

/**
 * What the canvas window says to the main window. What it asks of a closed main window, such as sharing a page or
 * starting a conversation, opens that window and waits for its page to be ready, and later messages wait behind it.
 */
export class CanvasWindowRequests {
  private waiting: CanvasWindowSyncMessage[] = [];

  constructor(private readonly mainWindow: MainWindowOfCanvas) {}

  fromCanvasWindow(message: CanvasWindowSyncMessage) {
    if (this.mainWindow.isOpen()) {
      if (this.waiting.length === 0) this.mainWindow.deliver(message);
      else this.waiting.push(message);
      return;
    }
    if (tellsOfItself(message)) return;
    this.waiting.push(message);
    this.mainWindow.open();
  }

  /** The main window's page asked for the nonce, so it listens now. */
  mainPageReady() {
    const waiting = this.waiting;
    this.waiting = [];
    waiting.forEach((message) => this.mainWindow.deliver(message));
  }
}
