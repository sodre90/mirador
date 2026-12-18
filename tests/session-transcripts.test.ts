import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import {
  claudeMessageSnippet,
  claudeTranscriptPaths,
  codexSessionFile,
  linesOf,
  matchingSnippet,
  messageSnippetOf,
  openOpencodeDatabase,
  opencodeDatabasePath,
  opencodeHoldsSession,
  opencodeMessageTexts,
  queryAsWritten,
  sessionStoreKeyFor,
  transcriptTexts,
  vibeSessionPath,
} from "../host/session-transcripts.ts";

const record = (fields: Record<string, unknown>) => JSON.stringify(fields);
const spoken = (type: "user" | "assistant", text: string) => record({ type, message: { role: type, content: [{ type: "text", text }] } });

test("a transcript line's message texts hold what user and agent said, not tool output, thinking or sidechains", () => {
  expect(transcriptTexts(spoken("user", "Remember the word heliotrope"))).toEqual(["Remember the word heliotrope"]);
  expect(transcriptTexts(spoken("assistant", "I will keep heliotrope in mind."))).toEqual(["I will keep heliotrope in mind."]);
  expect(transcriptTexts(record({ type: "user", message: { role: "user", content: "plain string content" } }))).toEqual(["plain string content"]);
  expect(transcriptTexts(record({ type: "user", isSidechain: true, message: { role: "user", content: "heliotrope from a subagent" } }))).toEqual([]);
  expect(
    transcriptTexts(
      record({
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", content: "heliotrope appears only in tool output" }] },
      }),
    ),
  ).toEqual([]);
  expect(
    transcriptTexts(
      record({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "thinking", thinking: "heliotrope?" }, { type: "tool_use", name: "Bash" }] },
      }),
    ),
  ).toEqual([]);
  expect(
    transcriptTexts(
      record({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "the answer" }] },
      }),
    ),
  ).toEqual(["the answer"]);
  expect(transcriptTexts(record({ type: "queue-operation", operation: "enqueue" }))).toEqual([]);
  expect(transcriptTexts("{ not json")).toEqual([]);
  expect(transcriptTexts("")).toEqual([]);
});

test("the snippet holds the matched text in lower-case terms, cut to one line around it", () => {
  expect(matchingSnippet(["Fix the AuthProvider bug"], "authprovider")).toBe("Fix the AuthProvider bug");
  expect(matchingSnippet(["nothing here"], "authprovider")).toBeNull();
  const windowed = matchingSnippet(["before ".repeat(50) + "heliotrope" + " after".repeat(50)], "heliotrope")!;
  expect(windowed.startsWith("…")).toBe(true);
  expect(windowed.endsWith("…")).toBe(true);
  expect(windowed).toContain("heliotrope");
  expect(windowed.length).toBeLessThan(250);
  expect(matchingSnippet(["two\nheliotrope lines\nfolded"], "heliotrope")).toBe("two heliotrope lines folded");
  expect(matchingSnippet(["first mentions heliotrope", "heliotrope comes again"], "heliotrope")).toBe("first mentions heliotrope");
});

test("transcripts are found under whichever short-named project directories Claude Code keeps them", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "mirador-search-"));
  mkdirSync(join(configDir, "projects", "-private-a-project"), { recursive: true });
  mkdirSync(join(configDir, "projects", "-private-b-long-path-shortened"), { recursive: true });
  writeFileSync(join(configDir, "projects", "-private-a-project", "s-1.jsonl"), spoken("user", "one"));
  writeFileSync(join(configDir, "projects", "-private-b-long-path-shortened", "s-2.jsonl"), spoken("user", "two"));
  writeFileSync(join(configDir, "projects", "-private-b-long-path-shortened", "s-3.jsonl"), spoken("user", "three"));
  const paths = await claudeTranscriptPaths(configDir, new Set(["s-1", "s-2"]));
  expect(paths.get("s-1")).toBe(join(configDir, "projects", "-private-a-project", "s-1.jsonl"));
  expect(paths.get("s-2")).toBe(join(configDir, "projects", "-private-b-long-path-shortened", "s-2.jsonl"));
  expect(paths.has("s-3")).toBe(false);
  expect((await claudeTranscriptPaths(join(configDir, "missing"), new Set(["s-1"]))).size).toBe(0);
});

test("codex keeps a session's rollout under sessions or archived_sessions, under its thread id and a reverted one after it", async () => {
  const codexHome = mkdtempSync(join(tmpdir(), "mirador-codex-"));
  const rollout = (folder: string, name: string) => join(codexHome, folder, "2025", "01", "05", name);
  const active = rollout("sessions", "rollout-2025-01-05T12-00-00-thread-1.jsonl");
  const reverted = rollout("sessions", "rollout-2025-01-05T12-00-00-thread-2_0f0e1d2c-3b4a-4c5d-8e9f-0a1b2c3d4e5f.jsonl");
  const archived = rollout("archived_sessions", "rollout-2025-01-05T12-00-00-thread-3.jsonl");
  const prefix = rollout("sessions", "rollout-2025-01-05T12-00-00-thread-10.jsonl");
  [active, reverted, archived, prefix].forEach((path) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  });
  expect(await codexSessionFile(codexHome, "thread-1")).toBe(active);
  expect(await codexSessionFile(codexHome, "thread-2")).toBe(reverted);
  expect(await codexSessionFile(codexHome, "thread-3")).toBe(archived);
  expect(await codexSessionFile(codexHome, "thread-")).toBeNull();
  expect(await codexSessionFile(codexHome, "thread")).toBeNull();
  expect(await codexSessionFile(codexHome, "../thread-1")).toBeNull();
  expect(await codexSessionFile(join(codexHome, "missing"), "thread-1")).toBeNull();
});

test("a transcript's search skips records that are not messages and stops at the first that matches", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-search-"));
  const path = join(dir, "s-1.jsonl");
  const longText = "x".repeat(500);
  writeFileSync(
    path,
    [
      record({ type: "queue-operation" }),
      record({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "about zebras in tool output" }] } }),
      spoken("user", longText),
      spoken("assistant", "The zebra migration went well."),
      spoken("assistant", "zebra again"),
    ].join("\n"),
  );
  const snippet = await claudeMessageSnippet(path, "zebra");
  expect(snippet).toContain("The zebra migration");
  expect(snippet).not.toContain("again");
  expect(await claudeMessageSnippet(path, "nothere")).toBeNull();
  expect(await claudeMessageSnippet(join(dir, "gone.jsonl"), "zebra")).toBeNull();
});

test("a line is passed over unparsed only when no message in it could hold the query", () => {
  const found = [
    ["She said \"Hello World\" twice", 'said "hello'],
    ["The path C:\\Users\\Me\\notes.txt", "c:\\users\\me"],
    ["Measured in \u212Aelvin, not Celsius", "kelvin"],
    ["Die Straße nach Ünterberg", "straße nach ün"],
    ["A tab\there and (brackets) [too] {all} $5.00 a+b?", "(brackets) [too] {all} $5.00 a+b?"],
  ];
  for (const [text, query] of found) {
    const lowerQuery = query.toLowerCase();
    expect(matchingSnippet([text], lowerQuery)).not.toBeNull();
    expect(queryAsWritten(lowerQuery).test(spoken("user", text))).toBe(true);
  }
  expect(queryAsWritten("zebra").test(spoken("user", "A giraffe"))).toBe(false);
});

const chunked = async function* (...chunks: (string | number[])[]) {
  for (const chunk of chunks) yield typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
};
const linesFrom = async (...chunks: (string | number[])[]) => Array.fromAsync(linesOf(chunked(...chunks)));

test("lines come whole however the chunks cut them, a line longer than many chunks too", async () => {
  expect(await linesFrom("first li", "ne goes o", "n and on", "\nsecond")).toEqual(["first line goes on and on", "second"]);
  expect(await linesFrom("one\n", "two\n")).toEqual(["one", "two"]);
  expect(await linesFrom("a\nb", "\n\nc\n")).toEqual(["a", "b", "", "c"]);
  expect(await linesFrom("caf", [0xc3], [0xa9, 0x0a], "next")).toEqual(["café", "next"]);
  expect(await linesFrom()).toEqual([]);
});

test("opencode's database follows XDG_DATA_HOME and there is none until opencode runs", () => {
  expect(opencodeDatabasePath({ XDG_DATA_HOME: "/srv/data" })).toBe(join("/srv/data", "opencode", "opencode.db"));
  expect(opencodeDatabasePath({})).toBe(join(homedir(), ".local", "share", "opencode", "opencode.db"));
  expect(openOpencodeDatabase(join(mkdtempSync(join(tmpdir(), "mirador-oc-")), "absent.db"))).toBeNull();
});

test("session store keys follow where each harness keeps its sessions, from the environment its agent runs with", () => {
  const storeKey = (harness: string, folder: string) => `${harness}:${resolve(folder)}`;
  expect(sessionStoreKeyFor("claude", { HOME: "/home/me" })).toBe(storeKey("claude", "/home/me/.claude"));
  expect(sessionStoreKeyFor("claude", { HOME: "/home/me", CLAUDE_CONFIG_DIR: "/work/claude" })).toBe(storeKey("claude", "/work/claude"));
  expect(sessionStoreKeyFor("opencode", { HOME: "/home/me" })).toBe(storeKey("opencode", "/home/me/.local/share"));
  expect(sessionStoreKeyFor("opencode", { HOME: "/home/me", XDG_DATA_HOME: "/srv/data" })).toBe(storeKey("opencode", "/srv/data"));
  expect(sessionStoreKeyFor("codex", { HOME: "/home/me", CODEX_HOME: "/work/codex" })).toBe(storeKey("codex", "/work/codex"));
  expect(sessionStoreKeyFor("copilot", { HOME: "/home/me", COPILOT_HOME: "/work/copilot" })).toBe(storeKey("copilot", "/work/copilot"));
  expect(sessionStoreKeyFor("pi", { HOME: "/home/me", PI_CODING_AGENT_DIR: "/work/pi" })).toBe(storeKey("pi", "/work/pi"));
  expect(sessionStoreKeyFor("antigravity", { HOME: "/home/me" })).toBe(storeKey("antigravity", "/home/me"));
  expect(sessionStoreKeyFor("vibe", { HOME: "/home/me" })).toBe(storeKey("vibe", "/home/me/.vibe"));
  expect(sessionStoreKeyFor("vibe", { VIBE_HOME: "/work/vibe" })).toBe(storeKey("vibe", "/work/vibe"));
  expect(sessionStoreKeyFor("claude", { CLAUDE_CONFIG_DIR: "/work/claude/" })).toBe(storeKey("claude", "/work/claude"));
  expect(sessionStoreKeyFor("opencode", { XDG_DATA_HOME: "/srv/data/../data" })).toBe(storeKey("opencode", "/srv/data"));
  expect(sessionStoreKeyFor("codex", { USERPROFILE: "/Users/me" })).toBe(storeKey("codex", "/Users/me/.codex"));
});

test("Vibe's unified session path stays inside its session root", () => {
  const home = mkdtempSync(join(tmpdir(), "mirador-vibe-"));
  expect(vibeSessionPath({ VIBE_HOME: home }, "session-1")).toBe(resolve(home, "logs", "session", "unified", "session-1"));
  expect(vibeSessionPath({ HOME: homedir() }, "session-1")).toBe(resolve(homedir(), ".vibe", "logs", "session", "unified", "session-1"));
  for (const id of ["", ".", "..", "../session-1", "a/b", "a\\b", "bad\0id"]) expect(vibeSessionPath({ VIBE_HOME: home }, id)).toBeNull();
});

const opencodeFixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-oc-"));
  const path = join(dir, "opencode.db");
  const db = new Database(path);
  db.run("CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER)");
  db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)");
  db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
  const say = (message: string, session: string, role: string, time: number, parts: [string, string][]) => {
    db.query("INSERT INTO message VALUES (?, ?, ?)").run(message, session, JSON.stringify({ role }));
    parts.forEach(([type, text], index) =>
      db
        .query("INSERT INTO part VALUES (?, ?, ?, ?, ?)")
        .run(`${message}-p${index}`, message, session, time + index, JSON.stringify(type === "text" ? { type, text } : { type, tool: text })),
    );
  };
  db.query("INSERT INTO session VALUES ('ses_1', '/w', 'Fix the login', 2)").run();
  say("m1", "ses_1", "user", 10, [
    ["text", "the bug hides in the session-search box"],
    ["tool", "session-search appears in tool output only"],
  ]);
  say("m2", "ses_1", "assistant", 20, [
    ["reasoning", "session-search in reasoning only"],
    ["text", "I fixed the session-search box."],
  ]);
  say("m3", "ses_1", "user", 30, [["text", "old word"]]);
  say("m9", "ses_2", "user", 5, [["text", "another session says session-search first"]]);
  return path;
};

test("opencode's stored texts are the session's user and agent messages, oldest first", () => {
  const db = openOpencodeDatabase(opencodeFixture());
  expect(db).not.toBeNull();
  expect(opencodeMessageTexts(db!, "ses_1")).toEqual(["the bug hides in the session-search box", "I fixed the session-search box.", "old word"]);
  expect(opencodeMessageTexts(db!, "ses_2")).toEqual(["another session says session-search first"]);
  expect(opencodeMessageTexts(db!, "ses-absent")).toEqual([]);
  db!.close();
});

test("a session's snippet comes from its transcript when Claude Code keeps it, and from opencode's records when opencode does", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-search-"));
  const transcript = join(dir, "s-1.jsonl");
  writeFileSync(transcript, [spoken("assistant", "The zebra migration went well."), spoken("assistant", "zebra again")].join("\n"));
  const transcriptSnippet = await messageSnippetOf("s-1", "zebra", new Map([["s-1", transcript]]), null);
  expect(transcriptSnippet).toContain("The zebra migration");
  expect(await messageSnippetOf("s-2", "zebra", new Map([["s-1", transcript]]), null)).toBeNull();

  const db = openOpencodeDatabase(opencodeFixture());
  expect(await messageSnippetOf("ses_1", "session-search", null, db)).toContain("session-search box");
  expect(await messageSnippetOf("ses-absent", "session-search", null, db)).toBeNull();
  db!.close();
  expect(await messageSnippetOf("ses_1", "session-search", null, null)).toBeNull();
});

test("opencode's database holds a session in session_v2 as opencode 2.x keeps it, in session as earlier versions did, or in either once migrated", () => {
  const databaseWith = (tables: Record<string, string[]>) => {
    const db = new Database(":memory:");
    for (const [table, ids] of Object.entries(tables)) {
      db.run(`CREATE TABLE ${table} (id TEXT PRIMARY KEY)`);
      for (const id of ids) db.run(`INSERT INTO ${table} (id) VALUES (?)`, [id]);
    }
    return db;
  };

  expect(opencodeHoldsSession(databaseWith({ session_v2: ["ses_new"] }), "ses_new")).toBe(true);
  expect(opencodeHoldsSession(databaseWith({ session: ["ses_old"] }), "ses_old")).toBe(true);
  const migrated = databaseWith({ session: ["ses_old"], session_v2: ["ses_new"] });
  expect([opencodeHoldsSession(migrated, "ses_old"), opencodeHoldsSession(migrated, "ses_new"), opencodeHoldsSession(migrated, "ses_gone")]).toEqual([true, true, false]);
  expect(opencodeHoldsSession(databaseWith({ project: ["p1"] }), "ses_new")).toBe(false);
});

const opencode2Fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "mirador-oc2-"));
  const path = join(dir, "opencode.db");
  const db = new Database(path);
  db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER)");
  db.run("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)");
  db.run("CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(message_id, ordinal))");
  const insertMessage = db.query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
  const insertPart = db.query("INSERT INTO session_part VALUES (?, ?, ?, ?, NULL, ?, ?, ?)");

  db.query("INSERT INTO session_v2 VALUES ('ses_v2', '/w', 'Opencode 2 session', 100)").run();
  insertMessage.run("m0", "ses_v2", "system", 0, 10, 10, JSON.stringify({ text: "system prompt with needle" }));
  insertMessage.run("m1", "ses_v2", "user", 1, 20, 20, JSON.stringify({ text: "find the opencode-2 needle here" }));
  insertMessage.run(
    "m2",
    "ses_v2",
    "assistant",
    2,
    30,
    30,
    JSON.stringify({
      content: [
        { type: "reasoning", text: "reasoning needle should be ignored" },
        { type: "tool", name: "read", text: "tool needle should be ignored" },
        { type: "text", text: "Found the needle in session_message." },
      ],
    }),
  );
  // An assistant message whose inline content is empty stores its text parts in session_part.
  insertMessage.run("m3", "ses_v2", "assistant", 3, 40, 40, JSON.stringify({ content: [] }));
  insertPart.run("m3", "ses_v2", 0, "reasoning", 41, 41, JSON.stringify({ type: "reasoning", text: "hidden thought" }));
  insertPart.run("m3", "ses_v2", 1, "text", 42, 42, JSON.stringify({ type: "text", text: "Reply from session_part." }));
  insertPart.run("m3", "ses_v2", 2, "text", 43, 43, "{malformed json");
  insertMessage.run("m4", "ses_v2", "compaction", 4, 50, 50, JSON.stringify({ text: "compaction summary" }));
  insertMessage.run("m5", "ses_v2", "user", 5, 60, 60, "{not json");
  insertMessage.run("m6", "ses_v2", "assistant", 6, 70, 70, JSON.stringify({ content: "not-an-array" }));
  insertMessage.run("m7", "ses_v2", "user", 7, 80, 80, JSON.stringify(["not-an-object"]));
  insertMessage.run("m_other", "ses_other", "user", 0, 5, 5, JSON.stringify({ text: "other session text" }));
  db.close();
  return path;
};

test("opencode 2.x stored texts come from session_message inline data and session_part fallbacks, ignoring system/reasoning/tool and malformed rows", async () => {
  const db = openOpencodeDatabase(opencode2Fixture());
  expect(db).not.toBeNull();
  expect(opencodeMessageTexts(db!, "ses_v2")).toEqual([
    "find the opencode-2 needle here",
    "Found the needle in session_message.",
    "Reply from session_part.",
  ]);
  expect(await messageSnippetOf("ses_v2", "opencode-2 needle", null, db)).toContain("opencode-2 needle");
  expect(await messageSnippetOf("ses_v2", "session_part", null, db)).toContain("Reply from session_part.");
  expect(await messageSnippetOf("ses_v2", "reasoning needle", null, db)).toBeNull();
  expect(await messageSnippetOf("ses_v2", "system prompt", null, db)).toBeNull();
  expect(opencodeMessageTexts(db!, "ses_absent")).toEqual([]);
  db!.close();
});

test("a migrated opencode database merges 1.x and 2.x messages by time without duplicating or leaking shared message ids", () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)");
  db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
  db.run("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)");

  // Migrated message present in both 1.x and 2.x tables under the same id.
  db.query("INSERT INTO message VALUES ('m_both', 'ses_mig', ?)").run(JSON.stringify({ role: "assistant" }));
  db.query("INSERT INTO part VALUES ('p_both', 'm_both', 'ses_mig', 10, ?)").run(JSON.stringify({ type: "text", text: "present in both" }));
  db.query("INSERT INTO session_message VALUES ('m_both', 'ses_mig', 'assistant', 1, 10, 10, ?)").run(
    JSON.stringify({ content: [{ type: "text", text: "present in both" }] }),
  );

  // Synthetic 2.x row sharing an id with a 1.x user message must not leak through the 1.x path.
  db.query("INSERT INTO message VALUES ('m_synth', 'ses_mig', ?)").run(JSON.stringify({ role: "user" }));
  db.query("INSERT INTO part VALUES ('p_synth', 'm_synth', 'ses_mig', 15, ?)").run(JSON.stringify({ type: "text", text: "synthetic prompt" }));
  db.query("INSERT INTO session_message VALUES ('m_synth', 'ses_mig', 'synthetic', 2, 15, 15, ?)").run(JSON.stringify({ text: "synthetic prompt" }));

  // Unmigrated 1.x row timed between two 2.x rows exercises chronological merge sorting.
  db.query("INSERT INTO message VALUES ('m_old_mid', 'ses_mig', ?)").run(JSON.stringify({ role: "user" }));
  db.query("INSERT INTO part VALUES ('p_old_mid', 'm_old_mid', 'ses_mig', 20, ?)").run(JSON.stringify({ type: "text", text: "from 1.x in the middle" }));

  // New 2.x-only message after it.
  db.query("INSERT INTO session_message VALUES ('m_new', 'ses_mig', 'user', 3, 30, 30, ?)").run(JSON.stringify({ text: "from 2.x after" }));

  expect(opencodeMessageTexts(db, "ses_mig")).toEqual(["present in both", "from 1.x in the middle", "from 2.x after"]);
  db.close();
});
