import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { Database } from "bun:sqlite";
import type { HarnessId, Launch, Profile } from "../shared/model.ts";
import { dshHomeOf } from "./acp/deepseek-program.ts";
import { profileEnvironmentToCome } from "./acp/harnesses.ts";
import { textOf } from "./claude-transcript.ts";

/** How far a match's snippet reaches around the matched text, in characters. */
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 140;

/**
 * The texts of the user and agent messages in one Claude Code transcript line: nothing for sidechains,
 * tool calls and results, thinking, system records and lines that are not a message at all.
 */
export function transcriptTexts(line: string): string[] {
  try {
    const record = JSON.parse(line);
    if (!record || typeof record !== "object" || record.isSidechain) return [];
    if (record.type !== "user" && record.type !== "assistant") return [];
    const text = textOf(record.message?.content).trim();
    return text ? [text] : [];
  } catch {
    return [];
  }
}

/** The first text holding the lower-cased query, cut to a one-line snippet around the match. */
export function matchingSnippet(texts: string[], lowerQuery: string): string | null {
  for (const text of texts) {
    const index = text.toLowerCase().indexOf(lowerQuery);
    if (index < 0) continue;
    const start = Math.max(0, index - SNIPPET_BEFORE);
    const end = Math.min(text.length, index + lowerQuery.length + SNIPPET_AFTER);
    const flat = text.slice(start, end).replace(/\s+/g, " ").trim();
    return `${start > 0 ? "…" : ""}${flat}${end < text.length ? "…" : ""}`;
  }
  return null;
}

/** The transcript files of the sessions, by session id, wherever Claude Code put them. */
export async function claudeTranscriptPaths(configDir: string, sessionIds: Set<string>): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  try {
    for await (const path of new Bun.Glob("*/*.jsonl").scan({ cwd: join(configDir, "projects"), absolute: true })) {
      const sessionId = basename(path, ".jsonl");
      if (sessionIds.has(sessionId)) paths.set(sessionId, path);
    }
  } catch {
    // no projects directory at all
  }
  return paths;
}

/**
 * A session's rollout file where Codex keeps it under `codexHome`: under sessions or archived_sessions, named
 * rollout-<timestamp>-<sessionId>.jsonl, or with _<rolloutId> after the session id once it was reverted. Null if none.
 */
export async function codexSessionFile(codexHome: string, sessionId: string): Promise<string | null> {
  if (!sessionId || sessionId === "." || sessionId === ".." || /[/\\]/.test(sessionId)) return null;
  for (const folder of ["sessions", "archived_sessions"]) {
    try {
      for await (const path of new Bun.Glob("**/rollout-*.jsonl").scan({ cwd: join(codexHome, folder), absolute: true })) {
        if (namesCodexSession(basename(path), sessionId)) return path;
      }
    } catch {
      // no sessions directory at all
    }
  }
  return null;
}

function namesCodexSession(name: string, sessionId: string) {
  if (!name.startsWith("rollout-") || !name.endsWith(".jsonl")) return false;
  const stem = name.slice(0, -".jsonl".length);
  const at = stem.indexOf(`-${sessionId}`);
  if (at < 0) return false;
  const after = stem.slice(at + 1 + sessionId.length);
  return after === "" || after.startsWith("_");
}

/**
 * The query as a transcript line spells it: JSON-escaped, matched with the case folding of `u` regexes, which finds
 * every text whose lower case holds the query. A line without it is passed over without being parsed.
 */
export const queryAsWritten = (lowerQuery: string) => new RegExp(JSON.stringify(lowerQuery).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");

/** The first message in a Claude Code transcript holding the lower-cased query, as a snippet; null if none does. */
export async function claudeMessageSnippet(path: string, lowerQuery: string): Promise<string | null> {
  const written = queryAsWritten(lowerQuery);
  try {
    for await (const line of linesOf(Bun.file(path).stream())) {
      if (!written.test(line)) continue;
      const snippet = matchingSnippet(transcriptTexts(line), lowerQuery);
      if (snippet !== null) return snippet;
    }
  } catch {
    // a transcript that vanished or cannot be read simply matches nothing
  }
  return null;
}

/**
 * The lines of a file's UTF-8 chunks, read chunk by chunk so that a transcript bigger than memory still scans. Only the
 * newest chunk is searched for line ends, so a line spanning many chunks costs no more than its length.
 */
export async function* linesOf(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of chunks) {
    const text = decoder.decode(chunk, { stream: true });
    const lastBreak = text.lastIndexOf("\n");
    if (lastBreak < 0) {
      pending += text;
      continue;
    }
    const lines = (pending + text.slice(0, lastBreak)).split("\n");
    pending = text.slice(lastBreak + 1);
    yield* lines;
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

/** Where opencode keeps its database, following XDG_DATA_HOME the way opencode does. */
export const opencodeDatabasePath = (environment: Record<string, string | undefined>): string =>
  join(environment.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "opencode.db");

/** opencode's database for reading, or null when there is none to read, as when opencode never ran. */
export function openOpencodeDatabase(path: string): Database | null {
  try {
    return new Database(path, { readonly: true });
  } catch {
    return null;
  }
}

/** opencode 2.x keeps its sessions in session_v2 and earlier versions in session; a database it migrated holds both. */
const OPENCODE_SESSION_TABLES = ["session_v2", "session"];

/** Whether opencode's database holds the session, in whichever of its session tables it has. */
export function opencodeHoldsSession(db: Database, sessionId: string): boolean {
  const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(({ name }) => name));
  return OPENCODE_SESSION_TABLES.filter((table) => tables.has(table)).some((table) => db.query(`SELECT 1 FROM ${table} WHERE id = ?`).get(sessionId) !== null);
}

/** The first message of a session holding the lower-cased query, as a snippet; null when none does. */
export async function messageSnippetOf(
  sessionId: string,
  lowerQuery: string,
  transcriptPaths: Map<string, string> | null,
  database: Database | null,
): Promise<string | null> {
  if (transcriptPaths) {
    const path = transcriptPaths.get(sessionId);
    return path ? claudeMessageSnippet(path, lowerQuery) : null;
  }
  if (!database) return null;
  try {
    return matchingSnippet(opencodeMessageTexts(database, sessionId), lowerQuery);
  } catch {
    return null;
  }
}

/** The texts of the user and agent messages opencode stored for a session, oldest first. */
export function opencodeMessageTexts(db: Database, sessionId: string): string[] {
  const rows = db
    .query(
      `SELECT json_extract(p.data, '$.text') AS text FROM part p JOIN message m ON m.id = p.message_id
       WHERE p.session_id = ? AND json_extract(p.data, '$.type') = 'text' AND json_extract(m.data, '$.role') IN ('user', 'assistant')
       ORDER BY p.time_created, p.id`,
    )
    .all(sessionId) as { text: unknown }[];
  return rows.flatMap(({ text }) => (typeof text === "string" && text ? [text] : []));
}

export function vibeSessionPath(environment: Record<string, string | undefined>, sessionId: string): string | null {
  if (!sessionId || sessionId.includes("\0") || /[/\\]/.test(sessionId)) return null;
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const root = resolve(environment.VIBE_HOME || join(home, ".vibe"), "logs", "session", "unified");
  const path = resolve(root, sessionId);
  return path.startsWith(`${root}${sep}`) ? path : null;
}

/** Mirrors `@deepseek-ai/dsh-session-persistence-jsonl`'s `encodeSegment` so session lookups never interpolate raw glob patterns. */
function encodeDeepseekSegment(raw: string): string {
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    out += ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch) ? ch : `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}

/** Whether DeepSeek Harness keeps a persisted session under `dshHome/sessions/<cwd>/<encodedSessionId>`. */
export async function deepseekSessionExists(dshHome: string, sessionId: string): Promise<boolean> {
  if (!sessionId) return false;
  const folderName = encodeDeepseekSegment(sessionId);
  const sessionsRoot = join(dshHome, "sessions");
  try {
    for (const workspace of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      let entries: string[];
      try {
        entries = readdirSync(join(sessionsRoot, workspace.name, folderName));
      } catch {
        continue;
      }
      if (entries.some((name) => name.startsWith("session") && name.includes(".jsonl"))) return true;
    }
  } catch {
    // no sessions directory at all
  }
  return false;
}

/** Where a harness keeps the sessions its agents run with `environment`, as one key for every profile sharing a store. */
export function sessionStoreKeyFor(harness: HarnessId, environment: Record<string, string | undefined>): string {
  const home = environment.HOME || environment.USERPROFILE || homedir();
  switch (harness) {
    case "claude":
      return `claude:${resolve(environment.CLAUDE_CONFIG_DIR || join(home, ".claude"))}`;
    case "opencode":
      return `opencode:${resolve(environment.XDG_DATA_HOME || join(home, ".local", "share"))}`;
    case "codex":
      return `codex:${resolve(environment.CODEX_HOME || join(home, ".codex"))}`;
    case "pi":
      return `pi:${resolve(environment.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"))}`;
    case "copilot":
      return `copilot:${resolve(environment.COPILOT_HOME || join(home, ".copilot"))}`;
    case "antigravity":
      return `antigravity:${resolve(environment.FAKE_AGY_SESSIONS || home)}`;
    case "vibe":
      return `vibe:${resolve(environment.VIBE_HOME || join(home, ".vibe"))}`;
    case "deepseek":
      return `deepseek:${dshHomeOf(environment)}`;
  }
}

/** Where a profile's harness keeps its sessions, so querying all profiles asks each distinct store only once. */
export function sessionStoreKey(profile: Profile): string {
  try {
    return sessionStoreKeyFor(profile.harness, profileEnvironmentToCome(profile));
  } catch {
    return `profile:${profile.id}`;
  }
}

/**
 * One launch per distinct harness session store across `profiles`, preferring `preferredProfileId` (e.g. the
 * workspace's default) when several profiles share a store.
 */
export function distinctSessionLaunches(profiles: Profile[], preferredProfileId: string | null): Launch[] {
  const preferred = preferredProfileId === null ? undefined : profiles.find(({ id }) => id === preferredProfileId);
  const ordered = preferred ? [preferred, ...profiles.filter(({ id }) => id !== preferred.id)] : profiles;
  const seen = new Set<string>();
  const launches: Launch[] = [];
  for (const profile of ordered) {
    const key = sessionStoreKey(profile);
    if (seen.has(key)) continue;
    seen.add(key);
    launches.push({ harness: profile.harness, profileId: profile.id });
  }
  return launches;
}
