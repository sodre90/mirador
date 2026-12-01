import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

export interface InstanceLock {
  release(): void;
}

const MAX_INCOMING_BYTES = 8192;

async function reachesRunningInstance(socketPath: string) {
  try {
    const socket = await Bun.connect({ unix: socketPath, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

/** Sends a URL to an already-running instance over its socket; returns false when no instance answers. */
export async function sendUrlToRunningInstance(socketPath: string, url: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: socketPath, socket: { data() {} } });
    socket.write(`${url.replace(/[\r\n]/g, "")}\n`);
    socket.end();
    return true;
  } catch {
    return false;
  }
}

/**
 * Linux and Windows tell a running app nothing when it is launched again (macOS sends "reopen"), so a second launch
 * connects to the first one's socket, which opens its window, and gets null back so it can quit. A URL handler can
 * write a single line over the same socket instead, so the running app opens that link directly. The newcomer hangs
 * up: had the first one closed the connection, the newcomer could see it reset before it opened and start a second app.
 * Binding is the claim, so of two launches at the same moment only one gets the socket.
 */
export async function claimSingleInstance(
  socketPath: string,
  onLaunchedAgain: () => void,
  onOpenUrl?: (url: string) => void,
): Promise<InstanceLock | null> {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  const listener = listenAt(socketPath, onLaunchedAgain, onOpenUrl) ?? (await listenInPlaceOfCrashedApp(socketPath, onLaunchedAgain, onOpenUrl));
  if (!listener) return null;
  return {
    release() {
      listener.stop(true);
      rmSync(socketPath, { force: true });
    },
  };
}

interface IncomingState {
  buffer: string;
  done: boolean;
}

/** Null when the socket file is taken, by a running app or one that crashed. */
function listenAt(socketPath: string, onLaunchedAgain: () => void, onOpenUrl?: (url: string) => void) {
  const finish = (state: IncomingState) => {
    if (state.done) return;
    state.done = true;
    const line = state.buffer.split(/\r?\n/, 1)[0]?.trim() ?? "";
    if (line && onOpenUrl) onOpenUrl(line);
    else onLaunchedAgain();
  };
  try {
    return Bun.listen<IncomingState>({
      unix: socketPath,
      socket: {
        open(socket) {
          socket.data = { buffer: "", done: false };
        },
        data(socket, chunk) {
          if (socket.data.done) return;
          if (socket.data.buffer.length < MAX_INCOMING_BYTES) {
            socket.data.buffer += Buffer.from(chunk).toString("utf8").slice(0, MAX_INCOMING_BYTES - socket.data.buffer.length);
          }
          if (socket.data.buffer.includes("\n")) finish(socket.data);
        },
        end(socket) {
          finish(socket.data);
        },
        close(socket) {
          finish(socket.data);
        },
      },
    });
  } catch (error) {
    if ((error as { code?: string }).code === "EADDRINUSE") return null;
    throw error;
  }
}

/** Two launches that both find a crashed app's socket can still both start: removing the file is not part of the claim. */
async function listenInPlaceOfCrashedApp(socketPath: string, onLaunchedAgain: () => void, onOpenUrl?: (url: string) => void) {
  if (await reachesRunningInstance(socketPath)) return null;
  rmSync(socketPath, { force: true });
  return listenAt(socketPath, onLaunchedAgain, onOpenUrl);
}
