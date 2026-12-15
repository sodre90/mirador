import type { AvailableCommand } from "@agentclientprotocol/sdk/unstable";
import { startsANewSession } from "./conversation-begun.ts";
import type { StoredEvent } from "./model.ts";

/** A command the agent takes as a message starting with /name, e.g. /compact; hint describes what may follow it. */
export interface SlashCommand {
  name: string;
  description: string;
  hint: string | null;
}

/** A plugin's tool the user runs from the slash menu, under the plugin's name. */
export interface PluginCommand extends SlashCommand {
  plugin: string;
}

/** What is typed after the `/` while the message is only a command name being written; null otherwise. */
export function slashQuery(text: string): string | null {
  return /^\/(\S*)$/.exec(text)?.[1] ?? null;
}

/**
 * The commands whose name holds the query: first those starting with it, the shortest (closest) first, then the rest
 * in the agent's order. A bare / lists them all in the agent's order.
 */
export function matchingCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  if (!query) return commands;
  const wanted = query.toLowerCase();
  const named = commands.filter(({ name }) => name.toLowerCase().includes(wanted));
  const startsWithQuery = ({ name }: SlashCommand) => name.toLowerCase().startsWith(wanted);
  const closestFirst = named.filter(startsWithQuery).toSorted((one, other) => one.name.length - other.name.length);
  return [...closestFirst, ...named.filter((command) => !startsWithQuery(command))];
}

/**
 * Whether Enter on the picked command sends it rather than writing it out: only one without a hint whose whole name is
 * typed. Picked from the list, a skill (Claude Code gives it a hint only when its SKILL.md sets one) waits for arguments.
 */
export const runsOnEnter = (command: SlashCommand, message: string) => !command.hint && message === `/${command.name}`;

/** The commands the agent last said it has in this conversation's session, or null if it has not said yet; another session's from before a move to a fresh one don't count. */
export function latestSlashCommands(events: StoredEvent[]): SlashCommand[] | null {
  const sinceNewSession = events.slice(events.findLastIndex(({ event }) => startsANewSession(event)) + 1);
  const latest = sinceNewSession.findLast(({ event }) => event.type === "acp" && event.update.sessionUpdate === "available_commands_update");
  if (latest?.event.type !== "acp" || latest.event.update.sessionUpdate !== "available_commands_update") return null;
  return latest.event.update.availableCommands.map(toSlashCommand);
}

/**
 * Mirador's own /clear. Claude Code's would carry on under a new session id that the conversation does not know, so
 * the cleared context would come back when the host next resumes the session.
 */
export const clearSlashCommand: SlashCommand = {
  name: "clear",
  description: "Start the agent afresh, without the conversation so far in its context; it stays on screen",
  hint: null,
};

export const isClearCommand = (message: string) => message.trim() === `/${clearSlashCommand.name}`;

/** The agent's own command that sums up its context to free room in it, as Claude Code's /compact does. */
export const COMPACT_COMMAND = "compact";

/** Mirador's own /reload: the agent starts again on the same conversation and reads its settings anew, such as an MCP server added since it started. */
export const reloadSlashCommand: SlashCommand = {
  name: "reload",
  description: "Start the agent again so it picks up changed settings, such as a newly added MCP server; the conversation goes on",
  hint: null,
};

export const isReloadCommand = (message: string) => message.trim() === `/${reloadSlashCommand.name}`;

/** /clear and /reload replace the agent's session, so messages sent after one go to the session it opens. */
export const replacesSession = (message: string) => isClearCommand(message) || isReloadCommand(message);

export const toSlashCommand = ({ name, description, input }: AvailableCommand): SlashCommand => ({
  name,
  description,
  hint: input?.hint ?? null,
});

/** The one of `commands` a message names first, and what follows its name; null when it names none of them. */
export function commandNamedIn(message: string, commands: SlashCommand[]): { command: SlashCommand; writtenArguments: string } | null {
  const [, first = "", rest = ""] = /^\s*(\S+)\s*([\s\S]*?)\s*$/.exec(message) ?? [];
  const command = commands.find(({ name }) => `/${name}` === first);
  return command ? { command, writtenArguments: rest } : null;
}
