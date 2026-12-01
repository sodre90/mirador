import { questionsOf } from "./ask.ts";
import type { AskItem, CanvasItem, CanvasItemKind, HarnessId, Person, PluginCanvasItem, Profile } from "./model.ts";
import { personGoesBy } from "./people.ts";
import { agentStandIn, authorLine, broughtAgentName, ROOM_CANVAS_TOOL, roomUtcTime, shownToAgents, type FramedAuthor, type Room } from "./rooms.ts";

/** Who made an item on a room's canvas, by the name and mark the room shows for them. */
export interface CanvasItemAuthor {
  name: string;
  harness?: HarnessId;
  /** Who owns this agent: the bringer for a brought agent; omitted for a room owner's own agent. */
  ownerPersonId?: string;
}

const isWaitingAsk = (item: CanvasItem): item is AskItem => item.kind === "ask" && item.status === "waiting";

/** Waiting questions on a room's canvas, oldest first so switcher pills keep their places as new ones arrive. */
export function waitingRoomAsks(items: CanvasItem[]): AskItem[] {
  return items.filter(isWaitingAsk).toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/**
 * Which item the canvas selects when a new one arrives: in a room, a waiting question already in front stays in front
 * rather than being yanked away by another agent's page or question.
 */
export function nextSelectionOnArrival(selectedId: string | null, items: CanvasItem[], onCanvasByDefault: string | null, inRoom: boolean): string | null {
  if (inRoom && selectedId !== null && items.some((item) => item.id === selectedId && isWaitingAsk(item))) return selectedId;
  return onCanvasByDefault;
}

/**
 * Which item the canvas shows once `settledId` is answered or withdrawn: in a room, the next waiting question if any
 * remain, rather than clearing to an empty canvas.
 */
export function nextSelectionAfterSettle(settledId: string, items: CanvasItem[], inRoom: boolean): string | null {
  if (!inRoom) return null;
  return waitingRoomAsks(items).find(({ id }) => id !== settledId)?.id ?? null;
}

/** Resolves which agent of `room` created a canvas item, by its conversation id or brought-agent stand-in. */
export function roomCanvasAuthorOf(room: Room, profiles: Profile[], people: Person[], nameless: string): (item: CanvasItem) => CanvasItemAuthor | null {
  const byConversation = new Map<string, CanvasItemAuthor>();
  for (const agent of room.agents) {
    const author: CanvasItemAuthor | null = agent.brought
      ? {
          name: broughtAgentName(personGoesBy(people.find(({ id }) => id === agent.brought!.personId), nameless), agent.brought.name),
          harness: agent.brought.harness,
          ownerPersonId: agent.brought.personId,
        }
      : (() => {
          const profile = profiles.find(({ id }) => id === agent.profileId);
          return profile ? { name: profile.name, harness: profile.harness } : null;
        })();
    if (!author) continue;
    if (agent.conversationId) byConversation.set(agent.conversationId, author);
    byConversation.set(agentStandIn(room.id, agent.profileId), author);
  }
  return (item) => byConversation.get(item.conversationId) ?? null;
}

export const ROOM_CANVAS_COUNT = 20;
export const ROOM_CANVAS_MOST = 50;
export const ROOM_CANVAS_CHARACTERS = 40_000;

export interface RoomCanvasEntry {
  item: CanvasItem;
  author: FramedAuthor;
  messageSeq?: number;
}

export interface RoomCanvasQuery {
  itemId?: string;
  kind?: CanvasItemKind;
  plugin?: string;
  agent?: string;
  search?: string;
  limit?: number;
  offset?: number;
  raw?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const kindLabelOf = (item: CanvasItem) => {
  if (item.kind === "show") return "page";
  if (item.kind === "ask") return "question";
  return item.plugin === item.type ? `plugin:${item.plugin}` : `plugin:${item.plugin}/${item.type}`;
};

const formatAnchor = (value: unknown): string | null => {
  if (!isRecord(value) || typeof value.path !== "string") return null;
  const line = typeof value.line === "number" ? value.line : null;
  const endLine = typeof value.endLine === "number" ? value.endLine : null;
  if (line === null) return value.path;
  return endLine !== null && endLine !== line ? `${value.path}:${line}-${endLine}` : `${value.path}:${line}`;
};

const shortSha = (value: unknown) => (typeof value === "string" ? value.slice(0, 10) : null);

function formatWalkthrough(item: PluginCanvasItem): string | null {
  if (item.plugin !== "review" || (item.type !== "review" && item.type !== "tour") || !isRecord(item.data)) return null;
  const data = item.data;
  const lines: string[] = [];

  if (isRecord(data.pullRequest)) {
    const pr = data.pullRequest;
    const ref = typeof pr.owner === "string" && typeof pr.repo === "string" && typeof pr.number === "number" ? `${pr.owner}/${pr.repo}#${pr.number}` : null;
    const url = typeof pr.url === "string" ? pr.url : null;
    if (ref || url) lines.push(`Pull request: ${[ref, url].filter(Boolean).join(" ")}`);
  }
  if (typeof data.repository === "string") lines.push(`Repository: ${data.repository}`);
  if (typeof data.folder === "string") lines.push(`Folder: ${data.folder}`);
  if (typeof data.base === "string") {
    const baseCommit = shortSha(data.baseCommit);
    const headCommit = shortSha(data.headCommit);
    const range = baseCommit && headCommit ? `${data.base} (${baseCommit}) -> ${headCommit}` : data.base;
    lines.push(`Range: ${range}`);
  }
  if (isRecord(data.changes) && typeof data.changes.since === "string") {
    const sinceCommit = shortSha(data.changes.sinceCommit);
    lines.push(`Changes since: ${sinceCommit ? `${data.changes.since} (${sinceCommit})` : data.changes.since}`);
  }
  if (typeof data.verdict === "string" && data.verdict.trim()) {
    lines.push("", "## Verdict", data.verdict.trim());
  }
  if (typeof data.summary === "string" && data.summary.trim()) {
    lines.push("", "## Summary", data.summary.trim());
  }

  if (Array.isArray(data.findings)) {
    lines.push("", `## Findings (${data.findings.length})`);
    if (data.findings.length === 0) {
      lines.push("None.");
    } else {
      data.findings.forEach((rawFinding, index) => {
        if (!isRecord(rawFinding)) return;
        const severity = typeof rawFinding.severity === "string" ? rawFinding.severity.toUpperCase() : "FINDING";
        const tags = [rawFinding.id, rawFinding.checked, rawFinding.decision].filter((part): part is string => typeof part === "string" && part.length > 0);
        const title = typeof rawFinding.title === "string" ? rawFinding.title : `Finding ${index + 1}`;
        lines.push("", `### #${index + 1} [${severity}] ${title}${tags.length > 0 ? ` (${tags.join(", ")})` : ""}`);
        const anchor = formatAnchor(rawFinding.at);
        if (anchor) lines.push(`At: ${anchor}`);
        if (typeof rawFinding.body === "string" && rawFinding.body.trim()) lines.push(rawFinding.body.trim());
        if (typeof rawFinding.evidence === "string" && rawFinding.evidence.trim()) lines.push(`Evidence: ${rawFinding.evidence.trim()}`);
      });
    }
  }

  if (Array.isArray(data.flow) && data.flow.length > 0) {
    lines.push("", `## Flow (${data.flow.length})`);
    data.flow.forEach((rawStep, index) => {
      if (!isRecord(rawStep)) return;
      const title = typeof rawStep.title === "string" ? rawStep.title : `Step ${index + 1}`;
      const anchor = formatAnchor(rawStep.at);
      lines.push(`${index + 1}. ${title}${anchor ? ` (${anchor})` : ""}`);
      if (typeof rawStep.say === "string" && rawStep.say.trim()) lines.push(`   ${rawStep.say.trim()}`);
    });
  }

  if (Array.isArray(data.answers) && data.answers.length > 0) {
    lines.push("", `## Conversation Answers (${data.answers.length})`);
    data.answers.forEach((rawAnswer, index) => {
      if (!isRecord(rawAnswer)) return;
      const where = typeof rawAnswer.path === "string" ? `${rawAnswer.path}${typeof rawAnswer.line === "number" ? `:${rawAnswer.line}` : ""}` : `Thread ${index + 1}`;
      const flags = [rawAnswer.decision, rawAnswer.resolve === true ? "resolve" : undefined].filter((part): part is string => typeof part === "string");
      lines.push(`- ${where}${flags.length > 0 ? ` (${flags.join(", ")})` : ""}`);
      if (typeof rawAnswer.body === "string" && rawAnswer.body.trim()) lines.push(`  ${rawAnswer.body.trim()}`);
    });
  }

  if (Array.isArray(data.files) && data.files.length > 0) {
    lines.push("", `## Changed Files (${data.files.length})`);
    for (const rawFile of data.files) {
      if (!isRecord(rawFile) || typeof rawFile.path !== "string") continue;
      const change = typeof rawFile.change === "string" ? rawFile.change : "modified";
      const counts = typeof rawFile.added === "number" && typeof rawFile.removed === "number" ? ` (+${rawFile.added} -${rawFile.removed})` : "";
      const renamed = typeof rawFile.oldPath === "string" ? ` (from ${rawFile.oldPath})` : "";
      const hidden = typeof rawFile.hiddenBecause === "string" ? ` — ${rawFile.hiddenBecause}` : "";
      lines.push(`- ${change} ${rawFile.path}${counts}${renamed}${hidden}`);
    }
  }

  lines.push("", `(Diff hunks and code excerpts omitted for brevity; call ${ROOM_CANVAS_TOOL} with itemId "${item.id}" and raw: true for the full JSON.)`);
  return lines.join("\n").trim();
}

function formatAskBody(item: AskItem, personNameOf?: (personId: string) => string): string {
  const lines: string[] = [];
  const questions = questionsOf(item);
  questions.forEach((question, index) => {
    const prefix = questions.length > 1 ? `${index + 1}. ` : "";
    lines.push(`${prefix}${question.question}`);
    for (const option of question.options) {
      const mark = option.recommended ? " (Recommended)" : "";
      const desc = option.description ? ` — ${option.description}` : "";
      lines.push(`  - ${option.label}${mark}${desc}`);
    }
    if (question.html?.trim()) {
      lines.push("  --- Context HTML ---", question.html.trim());
    }
  });
  if (item.answer) {
    lines.push("");
    const who = item.answer.answeredBy ? (personNameOf ? personNameOf(item.answer.answeredBy) : item.answer.answeredBy) : null;
    lines.push(`Answer: ${item.answer.label}${who ? ` (confirmed by ${shownToAgents(who)})` : ""}`);
    if (item.answer.note) lines.push(`Note: ${item.answer.note}`);
    if (item.answer.answers && item.answer.answers.length > 0) {
      item.answer.answers.forEach((each, index) => {
        lines.push(`  ${index + 1}. ${each.question} -> ${each.label}${each.note ? ` (${each.note})` : ""}`);
      });
    }
  }
  return lines.join("\n");
}

function formatItemBody(item: CanvasItem, raw: boolean, personNameOf?: (personId: string) => string): string {
  if (item.kind === "show") return item.html ?? "";
  if (item.kind === "ask") return formatAskBody(item, personNameOf);
  if (!raw) {
    const walkthrough = formatWalkthrough(item);
    if (walkthrough !== null) return walkthrough;
  }
  return JSON.stringify(item.data, null, 2);
}

function formatListLine({ item, author, messageSeq }: RoomCanvasEntry): string {
  const details = [
    item.id,
    kindLabelOf(item),
    `"${shownToAgents(item.title)}"`,
    authorLine(author),
    roomUtcTime(item.updatedAt ?? item.createdAt),
    `status: ${item.status}`,
    ...(item.kind === "plugin" && item.outcome ? [`outcome: ${shownToAgents(item.outcome)}`] : []),
    ...(item.kind === "plugin" && item.count ? [`count: ${shownToAgents(item.count)}`] : []),
    ...(messageSeq !== undefined ? [`#${messageSeq}`] : []),
  ];
  return details.join(" | ");
}

/** Lists items on the room's canvas, or reads one item's contents (with character pagination for long items). */
export function formatRoomCanvas(
  entries: RoomCanvasEntry[],
  { itemId, kind, plugin, agent, search, limit = ROOM_CANVAS_COUNT, offset = 0, raw = false }: RoomCanvasQuery,
  personNameOf?: (personId: string) => string,
): { ok: boolean; text: string } {
  if (itemId !== undefined) {
    const wanted = itemId.trim();
    const entry = entries.find(({ item }) => item.id === wanted);
    if (!entry) {
      return { ok: false, text: `No canvas item "${wanted}" exists in this room. Call ${ROOM_CANVAS_TOOL} without itemId to list the room's canvas items.` };
    }
    const { item, author, messageSeq } = entry;
    const meta = [
      `Canvas item ${item.id}`,
      `Kind: ${kindLabelOf(item)}`,
      `Title: ${shownToAgents(item.title)}`,
      `Author: ${authorLine(author)}`,
      `Created: ${roomUtcTime(item.createdAt)}${item.updatedAt && item.updatedAt !== item.createdAt ? ` | Updated: ${roomUtcTime(item.updatedAt)}` : ""}`,
      [
        `Status: ${item.status}`,
        ...(item.kind === "plugin" && item.outcome ? [`Outcome: ${shownToAgents(item.outcome)}`] : []),
        ...(item.kind === "plugin" && item.count ? [`Count: ${shownToAgents(item.count)}`] : []),
        ...(messageSeq !== undefined ? [`Message: #${messageSeq}`] : []),
      ].join(" | "),
    ];
    const body = formatItemBody(item, raw, personNameOf);
    const start = Math.max(0, Math.floor(offset));
    if (start >= body.length && body.length > 0) {
      return { ok: true, text: [...meta, "", `(Offset ${start} is at or past the end of this item's ${body.length} characters.)`].join("\n") };
    }
    const slice = body.slice(start, start + ROOM_CANVAS_CHARACTERS);
    const end = start + slice.length;
    const more =
      end < body.length
        ? `\n\n(Truncated: showing characters ${start}–${end} of ${body.length}. Call ${ROOM_CANVAS_TOOL} with itemId "${item.id}" and offset ${end}${raw ? " and raw: true" : ""} to read more.)`
        : "";
    return { ok: true, text: [...meta, "", slice + more].join("\n") };
  }

  const pluginQuery = plugin?.trim().toLowerCase();
  const agentQuery = agent?.trim().toLowerCase();
  const searchQuery = search?.trim().toLowerCase();
  const filtered = Boolean(kind || pluginQuery || agentQuery || searchQuery);
  const matching = entries.filter(({ item, author }) => {
    if (kind && item.kind !== kind) return false;
    if (pluginQuery && (item.kind !== "plugin" || item.plugin.toLowerCase() !== pluginQuery)) return false;
    if (agentQuery && !author.name.toLowerCase().includes(agentQuery)) return false;
    if (searchQuery && !item.title.toLowerCase().includes(searchQuery)) return false;
    return true;
  });
  if (matching.length === 0) {
    return { ok: true, text: filtered ? "No item on the room's canvas matches." : "The room's canvas has no items yet." };
  }
  const shown = matching.slice(-Math.min(Math.max(limit, 1), ROOM_CANVAS_MOST));
  const earlier = matching.length - shown.length;
  const lines = [
    ...(earlier > 0 ? [`(${earlier} earlier ${earlier === 1 ? "item" : "items"} not shown; pass search, agent, plugin, kind, or a larger limit to narrow them)`] : []),
    ...shown.map(formatListLine),
    `Call ${ROOM_CANVAS_TOOL} with itemId to read an item's contents.`,
  ];
  return { ok: true, text: lines.join("\n") };
}
