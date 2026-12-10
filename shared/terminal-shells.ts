/** Terminal shells Mirador discovers and lets the owner pick on each platform. */
export const knownTerminalShellIds = ["zsh", "bash", "fish", "sh", "pwsh", "powershell", "cmd", "git-bash"] as const;

export type KnownTerminalShellId = (typeof knownTerminalShellIds)[number];

export const knownTerminalShellNames: Record<KnownTerminalShellId, string> = {
  zsh: "zsh",
  bash: "bash",
  fish: "fish",
  sh: "sh",
  pwsh: "PowerShell 7",
  powershell: "Windows PowerShell",
  cmd: "Command Prompt",
  "git-bash": "Git Bash",
};

/** Stored host setting: null uses the platform default (login shell on macOS/Linux, PowerShell on Windows). */
export type TerminalShellSetting = KnownTerminalShellId | null;

export interface TerminalShellOption {
  id: KnownTerminalShellId;
  label: string;
}

export interface TerminalShellState {
  setting: TerminalShellSetting;
  /** Human-readable name of the platform default shell shown next to Default in Settings. */
  defaultLabel: string;
  /** Shells found on the host computer, in display order. */
  found: TerminalShellOption[];
}

export const UNKNOWN_TERMINAL_SHELLS: TerminalShellState = { setting: null, defaultLabel: "", found: [] };

export const isKnownTerminalShellId = (value: unknown): value is KnownTerminalShellId =>
  typeof value === "string" && knownTerminalShellIds.includes(value as KnownTerminalShellId);

export const isTerminalShellSetting = (value: unknown): value is TerminalShellSetting => value === null || isKnownTerminalShellId(value);
