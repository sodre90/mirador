import { isAbsolute, relative, sep } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { questionsOf } from "../shared/ask.ts";
import type { AskItem, PendingAsk, PendingPermissionRequest } from "../shared/model.ts";
import type { AskedPermission } from "../shared/room-permissions.ts";
import { notificationBody, titleIncludesDetail } from "../shared/system-notifications.ts";
import { cutWithEllipsis } from "../shared/text-cut.ts";
import { toPosix } from "./paths.ts";

/** As much of a command as a list of waiting conversations shows; the conversation has all of it. */
const COMMAND_SHOWN = 500;

function stringField(value: unknown, key: string) {
  const field = (value as Record<string, unknown> | null | undefined)?.[key];
  return typeof field === "string" ? field : null;
}

const shortened = (text: string) => cutWithEllipsis(text, COMMAND_SHOWN);

/** The request as the host judges it by itself: with the whole command, and every path its locations and diffs name. */
export function askedPermissionOf(toolCall: acp.ToolCallUpdate, kindSeenBefore: acp.ToolKind | null): AskedPermission {
  const toolKind = toolCall.kind ?? kindSeenBefore;
  const title = toolCall.title ?? "a tool";
  const diffPaths = (toolCall.content ?? []).flatMap((content) => (content.type === "diff" ? [content.path] : []));
  return {
    toolKind,
    title,
    command: toolKind === "execute" ? (stringField(toolCall.rawInput, "command") ?? stringField(toolCall.rawInput, "CommandLine") ?? title) : null,
    paths: [...new Set([...(toolCall.locations ?? []).map(({ path }) => path), ...diffPaths])],
  };
}

/** The request as pages list it, from what the host judged of it: a command cut short, with the agent's description of it. */
export function pendingPermission(
  permissionId: string,
  { toolKind, title, command }: AskedPermission,
  { toolCall, options }: Pick<acp.RequestPermissionRequest, "toolCall" | "options">,
): PendingPermissionRequest {
  return {
    kind: "permission",
    permissionId,
    title,
    toolKind,
    command: command === null ? null : shortened(command),
    description: command === null ? null : (stringField(toolCall.rawInput, "description") ?? stringField(toolCall.rawInput, "toolSummary")),
    options,
  };
}

export function pendingAsk(item: AskItem): PendingAsk {
  const questions = questionsOf(item);
  const first = questions[0];
  return {
    kind: "ask",
    itemId: item.id,
    question: first?.question ?? item.title,
    choices: (first?.options ?? []).map(({ label, description, recommended }) => ({ label, ...(description && { description }), ...(recommended && { recommended }) })),
    allowOther: first?.allowOther ?? false,
    multiple: first?.multiple ?? false,
    questions: questions.length,
    previews: questions.some(({ html, options }) => Boolean(html) || options.some((option) => Boolean(option.html))),
    ...(first?.secret && { secret: true as const }),
  };
}

function relativeToWorkspace(filePath: string, workspacePath: string | undefined) {
  if (!workspacePath) return filePath;
  const rel = relative(workspacePath, filePath);
  return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? toPosix(rel) : filePath;
}

/** Detail text for a permission notification when the tool's title doesn't already carry it. */
export function permissionDetailText(title: string | null | undefined, detail: string | null | undefined): string | undefined {
  if (!detail) return undefined;
  const trimmed = notificationBody(detail);
  return trimmed && !(title && titleIncludesDetail(title, trimmed)) ? trimmed : undefined;
}

/** What a permission notification adds beside the tool's title: the command for shell calls, workspace-relative file path(s), or a URL/query/description. */
export function permissionDetailOf(toolCall: acp.ToolCallUpdate, asked: AskedPermission, workspacePath?: string): string | undefined {
  const title = toolCall.title ?? null;
  if (asked.toolKind === "execute") {
    const command = stringField(toolCall.rawInput, "command") ?? stringField(toolCall.rawInput, "CommandLine") ?? asked.command;
    if (command) return permissionDetailText(title, command);
    const description = stringField(toolCall.rawInput, "description") ?? stringField(toolCall.rawInput, "toolSummary");
    return permissionDetailText(title, description);
  }
  const inputPath =
    stringField(toolCall.rawInput, "file_path") ??
    stringField(toolCall.rawInput, "path") ??
    stringField(toolCall.rawInput, "Path") ??
    stringField(toolCall.rawInput, "TargetFile") ??
    stringField(toolCall.rawInput, "AbsolutePath");
  const rawPaths = asked.paths.length > 0 ? asked.paths : inputPath ? [inputPath] : [];
  if (rawPaths.length > 0) {
    const shown = [...new Set(rawPaths.map((path) => relativeToWorkspace(path, workspacePath)))].join(", ");
    return permissionDetailText(title, shown);
  }
  const extra =
    stringField(toolCall.rawInput, "url") ??
    stringField(toolCall.rawInput, "query") ??
    stringField(toolCall.rawInput, "pattern") ??
    stringField(toolCall.rawInput, "description") ??
    stringField(toolCall.rawInput, "toolSummary");
  return permissionDetailText(title, extra);
}
