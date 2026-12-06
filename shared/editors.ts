/** The editors Mirador knows how to open a file at a line in, in the order it picks the first one found. */
export const knownEditorIds = ["idea", "code", "cursor", "zed", "subl"] as const;

export type KnownEditorId = (typeof knownEditorIds)[number];

export const knownEditorNames: Record<KnownEditorId, string> = {
  idea: "IDEA",
  code: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  subl: "Sublime Text",
};

/** What Settings say Open in … uses: the first editor found, one Mirador knows, or a command line of the owner's. */
export type EditorSetting = { editor: "first-found" } | { editor: KnownEditorId } | { editor: "custom"; command: string };

export interface EditorState {
  setting: EditorSetting;
  /** The known editors whose launchers this host finds, in knownEditorIds' order. */
  found: KnownEditorId[];
  /** The name Open in … buttons show; null when the first editor found is wanted and none is. */
  opensIn: string | null;
}

export const isKnownEditorId = (value: unknown): value is KnownEditorId => knownEditorIds.includes(value as KnownEditorId);

export function isEditorSetting(value: unknown): value is EditorSetting {
  if (typeof value !== "object" || value === null) return false;
  const { editor, command } = value as { editor?: unknown; command?: unknown };
  return editor === "first-found" || isKnownEditorId(editor) || (editor === "custom" && typeof command === "string");
}

/** How this computer opens files of another machine in an editor here: over SSH with Settings' editor, or with a command of its own. */
export interface MachineEditorSetting {
  /** SSH host alias or user@host[:port] for this machine, e.g. `devbox` or `alice@10.0.0.5:2222`; empty when only `command` is set. */
  sshHost: string;
  /** Optional command run on this computer instead of Settings' editor; fills `{ssh}`, `{project}`, `{file}`, `{line}`. */
  command?: string;
}

export interface ParsedSshHost {
  user?: string;
  host: string;
  port?: number;
}

const SSH_USER = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const SSH_HOST = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const SSH_IPV6 = /^\[([0-9A-Fa-f:]+)\](?::([1-9][0-9]{0,4}))?$/;
const SSH_PORT = /^[1-9][0-9]{0,4}$/;
const MAX_SSH_HOST_LENGTH = 255;

/** Parses an SSH host alias or `[user@]host[:port]` (IPv6 bracketed); rejects leading `-`, whitespace, paths and shell characters. */
export function parseSshHost(value: string): ParsedSshHost | null {
  if (value.length === 0 || value.length > MAX_SSH_HOST_LENGTH) return null;
  let user: string | undefined;
  let rest = value;
  const at = value.indexOf("@");
  if (at !== -1) {
    if (value.indexOf("@", at + 1) !== -1) return null;
    user = value.slice(0, at);
    rest = value.slice(at + 1);
    if (!SSH_USER.test(user)) return null;
  }
  if (rest.startsWith("[")) {
    const match = rest.match(SSH_IPV6);
    if (!match) return null;
    const port = match[2] ? Number(match[2]) : undefined;
    if (port !== undefined && port > 65535) return null;
    return { ...(user && { user }), host: `[${match[1]}]`, ...(port !== undefined && { port }) };
  }
  const colon = rest.indexOf(":");
  if (colon !== -1) {
    if (rest.indexOf(":", colon + 1) !== -1) return null;
    const host = rest.slice(0, colon);
    const portText = rest.slice(colon + 1);
    if (!SSH_HOST.test(host) || !SSH_PORT.test(portText)) return null;
    const port = Number(portText);
    if (port > 65535) return null;
    return { ...(user && { user }), host, port };
  }
  if (!SSH_HOST.test(rest)) return null;
  return { ...(user && { user }), host: rest };
}

export const isValidSshHost = (value: string) => parseSshHost(value) !== null;

export function isMachineEditorSetting(value: unknown): value is MachineEditorSetting {
  if (typeof value !== "object" || value === null) return false;
  const { sshHost, command } = value as { sshHost?: unknown; command?: unknown };
  return typeof sshHost === "string" && (command === undefined || typeof command === "string");
}

/** Trims a machine's remote-editor setting; returns null when both fields are blank. */
export function normalizeMachineEditor(value: MachineEditorSetting | null | undefined): MachineEditorSetting | null {
  if (!value) return null;
  const sshHost = value.sshHost.trim();
  const command = value.command?.trim() ?? "";
  if (!sshHost && !command) return null;
  return { sshHost, ...(command && { command }) };
}

/** What "Open in …" buttons show for a remote machine's frame: its custom program, this computer's editor when SSH is set, or null for the canvas fallback. */
export function remoteOpensIn(localOpensIn: string | null, machineEditor: MachineEditorSetting | null | undefined): string | null {
  const normalized = normalizeMachineEditor(machineEditor);
  if (!normalized) return null;
  if (normalized.command) {
    const firstWord = normalized.command.match(/^"([^"]*)"|^'([^']*)'|^(\S+)/);
    const program = firstWord?.[1] ?? firstWord?.[2] ?? firstWord?.[3] ?? "";
    const base = program.split(/[\\/]/).at(-1) ?? "";
    return base.replace(/\.[^.]+$/, "") || null;
  }
  return localOpensIn;
}
