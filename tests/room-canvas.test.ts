import { describe, expect, test } from "bun:test";
import type { AskItem, CanvasItem, Person, PluginCanvasItem, Profile, ShowItem } from "../shared/model.ts";
import { formatRoomCanvas, nextSelectionAfterSettle, nextSelectionOnArrival, ROOM_CANVAS_CHARACTERS, roomCanvasAuthorOf, waitingRoomAsks, type RoomCanvasEntry } from "../shared/room-canvas.ts";
import { agentStandIn, type Room } from "../shared/rooms.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";

const showItem = (id: string, conversationId: string, createdAt: number): ShowItem => ({
  id,
  conversationId,
  kind: "show",
  title: `Page ${id}`,
  html: "<p>hi</p>",
  status: "shown",
  createdAt,
  updatedAt: createdAt,
});

const askItem = (id: string, conversationId: string, createdAt: number, status: AskItem["status"] = "waiting"): AskItem => ({
  id,
  conversationId,
  kind: "ask",
  title: `Question ${id}`,
  question: `Question ${id}`,
  options: [{ label: "A" }, { label: "B" }],
  allowOther: true,
  status,
  createdAt,
  updatedAt: createdAt,
});

describe("room canvas concurrent questions", () => {
  test("waitingRoomAsks returns only waiting asks, ordered oldest first", () => {
    const items: CanvasItem[] = [
      showItem("s1", "c1", 100),
      askItem("a2", "c2", 300, "waiting"),
      askItem("a0", "c1", 150, "answered"),
      askItem("a1", "c1", 200, "waiting"),
      askItem("a3", "c2", 250, "cancelled"),
    ];
    expect(waitingRoomAsks(items).map(({ id }) => id)).toEqual(["a1", "a2"]);
  });

  test("nextSelectionOnArrival does not steal focus from a waiting question in a room", () => {
    const a1 = askItem("a1", "c1", 100, "waiting");
    const a2 = askItem("a2", "c2", 200, "waiting");
    const s1 = showItem("s1", "c3", 300);

    expect(nextSelectionOnArrival("a1", [a1, a2], "a2", true)).toBe("a1");
    expect(nextSelectionOnArrival("a1", [a1, s1], "s1", true)).toBe("a1");
    expect(nextSelectionOnArrival("s1", [s1, a2], "a2", true)).toBe("a2");
    expect(nextSelectionOnArrival(null, [a1, a2], "a2", true)).toBe("a2");
    expect(nextSelectionOnArrival("a1", [a1, a2], "a2", false)).toBe("a2");
  });

  test("nextSelectionAfterSettle auto-advances to the next waiting question, in and outside rooms", () => {
    const settled = askItem("a1", "c1", 100, "answered");
    const waiting1 = askItem("a2", "c2", 200, "waiting");
    const waiting2 = askItem("a3", "c3", 300, "waiting");

    expect(nextSelectionAfterSettle("a1", [settled, waiting1, waiting2])).toBe("a2");
    expect(nextSelectionAfterSettle("a1", [settled])).toBeNull();
    expect(nextSelectionAfterSettle("a2", [settled, waiting1, waiting2])).toBe("a3");
  });

  test("roomCanvasAuthorOf resolves both room agents and brought agents", () => {
    const room: Room = {
      id: "r1",
      name: "Garden",
      workspaceId: "w1",
      agents: [
        { profileId: "p1", conversationId: "c1", answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false },
        {
          profileId: "b1",
          conversationId: null,
          answering: null,
          model: null,
          effort: null,
          variables: {},
          wholeHostEnvironment: false,
          brought: { personId: "mia", name: "Coder", harness: "pi", here: true },
        },
      ],
      permissions: "read-freely",
      people: [{ personId: "mia", role: "member" }],
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 1,
    };
    const profiles: Profile[] = [
      {
        id: "p1",
        name: "Builder",
        harness: "claude",
        environment: "",
        prelaunch: "",
        model: null,
        mode: null,
        effort: null,
        bypassPermissions: false,
        askMode: "wait",
        color: null,
        pluginsOff: [],
        createdAt: 1,
      },
    ];
    const people: Person[] = [{ id: "mia", number: 2, name: "Mia", color: null }];
    const authorOf = roomCanvasAuthorOf(room, profiles, people, "Nameless");

    expect(authorOf(showItem("s1", "c1", 1))).toEqual({ name: "Builder", harness: "claude" });
    expect(authorOf(showItem("s2", agentStandIn("r1", "b1"), 2))).toEqual({ name: "Coder (Mia)", harness: "pi", ownerPersonId: "mia" });
    expect(authorOf(showItem("s3", "other", 3))).toBeNull();
  });
});

describe("formatRoomCanvas", () => {
  const reviewItem = (id: string): PluginCanvasItem => ({
    id,
    conversationId: "c1",
    kind: "plugin",
    plugin: "review",
    type: "review",
    icon: "⇄",
    placement: "page",
    title: "Second read of upgrade guides",
    outcome: "Follow-up changes recommended",
    status: "shown",
    createdAt: Date.UTC(2026, 11, 1, 22, 49),
    data: {
      repository: "/repo",
      base: "6e1914c",
      baseCommit: "6e1914c70000",
      headCommit: "a488d0dc0000",
      pullRequest: { owner: "org", repo: "guides", number: 42, url: "https://github.com/org/guides/pull/42" },
      verdict: "Follow-up changes recommended: a few examples are not safe to copy.",
      summary: "Checked syntax and links across 8 guides.",
      flow: [{ title: "Capture baseline", at: { path: "team/19.md", line: 19, endLine: 39 }, say: "Reads Iceberg tables first.", excerpt: { startLine: 19, lines: ["huge excerpt"] } }],
      findings: [
        {
          id: "finding-1",
          severity: "issue",
          checked: "confirmed",
          decision: "keep",
          at: { path: "team/14.md", line: 137, endLine: 140 },
          title: "Oozie block fails to parse",
          body: "Quote the property value before pasting.",
          evidence: "Tested with bash -n.",
          excerpt: { startLine: 135, lines: ["huge excerpt"] },
        },
      ],
      answers: [{ path: "team/14.md", line: 20, decision: "keep", resolve: true, body: "Fixed in the latest commit." }],
      files: [{ path: "team/14.md", oldPath: null, change: "modified", added: 12, removed: 3, hiddenBecause: null, hunks: [{ header: "@@ -1 +1 @@", newStart: 1, rows: [{ kind: "added", oldLine: null, newLine: 1, text: "HUGE_DIFF_MARKER" }] }] }],
    },
  });

  const entries: RoomCanvasEntry[] = [
    { item: showItem("page-1", "c2", Date.UTC(2026, 11, 1, 22, 30)), author: { role: "agent", name: "Claude Cloudera" }, messageSeq: 279 },
    {
      item: {
        ...askItem("ask-1", "c2", Date.UTC(2026, 11, 1, 22, 40), "answered"),
        options: [
          { label: "Organizers pre-load it", description: "Avoids OOM", recommended: true },
          { label: "Testers load it" },
        ],
        answer: { label: "Organizers pre-load it", deliveredAs: "tool-result", answeredBy: "owner-1" },
      },
      author: { role: "agent", name: "Claude Cloudera" },
      messageSeq: 280,
    },
    { item: reviewItem("rev-1"), author: { role: "agent", name: "Pi Sandbox GPT" }, messageSeq: 281 },
  ];

  test("lists items with ids, kinds, titles, authors, outcomes, and filters", () => {
    const all = formatRoomCanvas(entries, {});
    expect(all.ok).toBe(true);
    expect(all.text).toContain('page-1 | page | "Page page-1" | [agent] Claude Cloudera | 2026-12-01 22:30 UTC | status: shown | #279');
    expect(all.text).toContain('rev-1 | plugin:review | "Second read of upgrade guides" | [agent] Pi Sandbox GPT | 2026-12-01 22:49 UTC | status: shown | outcome: Follow-up changes recommended | #281');

    const byPlugin = formatRoomCanvas(entries, { plugin: "review" });
    expect(byPlugin.text).toContain("rev-1");
    expect(byPlugin.text).not.toContain("page-1");

    const byAgent = formatRoomCanvas(entries, { agent: "claude" });
    expect(byAgent.text).toContain("page-1");
    expect(byAgent.text).not.toContain("rev-1");

    const byKind = formatRoomCanvas(entries, { kind: "ask" });
    expect(byKind.text).toContain("ask-1");
    expect(byKind.text).not.toContain("page-1");

    expect(formatRoomCanvas(entries, { search: "nonexistent" }).text).toBe("No item on the room's canvas matches.");
    expect(formatRoomCanvas([], {}).text).toBe("The room's canvas has no items yet.");
  });

  test("formats review items concisely by default and exposes raw JSON on request", () => {
    const formatted = formatRoomCanvas(entries, { itemId: "rev-1" });
    expect(formatted.ok).toBe(true);
    expect(formatted.text).toContain("Pull request: org/guides#42 https://github.com/org/guides/pull/42");
    expect(formatted.text).toContain("## Verdict\nFollow-up changes recommended: a few examples are not safe to copy.");
    expect(formatted.text).toContain("### #1 [ISSUE] Oozie block fails to parse (finding-1, confirmed, keep)");
    expect(formatted.text).toContain("At: team/14.md:137-140");
    expect(formatted.text).toContain("Evidence: Tested with bash -n.");
    expect(formatted.text).toContain("1. Capture baseline (team/19.md:19-39)");
    expect(formatted.text).toContain("- modified team/14.md (+12 -3)");
    expect(formatted.text).not.toContain("HUGE_DIFF_MARKER");

    const raw = formatRoomCanvas(entries, { itemId: "rev-1", raw: true });
    expect(raw.ok).toBe(true);
    expect(raw.text).toContain("HUGE_DIFF_MARKER");
  });

  test("formats ask items with recommended options and confirmer name, paginates long items, and errors on missing ids", () => {
    const ask = formatRoomCanvas(entries, { itemId: "ask-1" }, (id) => (id === "owner-1" ? "Ann" : id));
    expect(ask.ok).toBe(true);
    expect(ask.text).toContain("Organizers pre-load it (Recommended) — Avoids OOM");
    expect(ask.text).toContain("Answer: Organizers pre-load it (confirmed by Ann)");

    const huge: RoomCanvasEntry = { item: { ...showItem("huge-1", "c1", 100), html: "x".repeat(ROOM_CANVAS_CHARACTERS + 25) }, author: { role: "agent", name: "Builder" } };
    const firstPage = formatRoomCanvas([huge], { itemId: "huge-1" });
    expect(firstPage.text).toContain(`offset ${ROOM_CANVAS_CHARACTERS}`);
    const secondPage = formatRoomCanvas([huge], { itemId: "huge-1", offset: ROOM_CANVAS_CHARACTERS });
    expect(secondPage.text).toContain("x".repeat(25));
    expect(secondPage.text).not.toContain("Truncated:");

    expect(formatRoomCanvas(entries, { itemId: "missing" })).toEqual({
      ok: false,
      text: 'No canvas item "missing" exists in this room. Call room_canvas without itemId to list the room\'s canvas items.',
    });
  });
});
