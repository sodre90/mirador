import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { AntigravitySubagentLinks, antigravityAppDataDir, readAntigravitySubagentLaunch } from "../host/antigravity-subagents.ts";
import { ANTIGRAVITY_SUBAGENT_META_KEY } from "../shared/timeline.ts";

const tempFolders: string[] = [];

function makeTempDir() {
  const folder = mkdtempSync(join(tmpdir(), "mirador-agy-subagents-"));
  tempFolders.push(folder);
  return folder;
}

afterEach(() => {
  tempFolders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }));
});

function writeChildTranscript(appDataDir: string, childId: string, sender: string, prompt: string) {
  const folder = join(appDataDir, "brain", childId, ".system_generated", "logs");
  mkdirSync(folder, { recursive: true });
  const content = `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-30T11:18:24Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${prompt}\n</SYSTEM_MESSAGE>`;
  writeFileSync(join(folder, "transcript.jsonl"), `${JSON.stringify({ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content })}\n`);
}

describe("Antigravity subagent links", () => {
  test("antigravityAppDataDir follows the profile's HOME", () => {
    expect(antigravityAppDataDir({ HOME: "/tmp/custom-home" })).toBe(join("/tmp/custom-home", ".gemini", "antigravity-cli"));
  });

  test("pairs parallel out-of-order subagents with their exact invoke_subagent call from child transcripts", () => {
    const appDataDir = makeTempDir();
    const parentSession = "63757cf8-af6d-4875-a63f-95db993e2bd8";
    const child117 = "0cdf8688-2808-4832-b8d6-60f43ab88484";
    const child119 = "c59719b3-d2d5-4f44-a030-7d18632a07af";
    writeChildTranscript(appDataDir, child117, parentSession, "Review PR #117 carefully.");
    writeChildTranscript(appDataDir, child119, parentSession, "Review PR #119 carefully.");

    const links = new AntigravitySubagentLinks((childId) => readAntigravitySubagentLaunch(appDataDir, childId));
    links.note({ sessionUpdate: "tool_call", toolCallId: "call_117", name: "invoke_subagent", title: "Run invoke_subagent", status: "in_progress", rawInput: { Role: "PR 117", Prompt: "Review PR #117 carefully." } } as acp.SessionUpdate);
    links.note({ sessionUpdate: "tool_call", toolCallId: "call_119", name: "invoke_subagent", title: "Run invoke_subagent", status: "in_progress", rawInput: { Role: "PR 119", Prompt: "Review PR #119 carefully." } } as acp.SessionUpdate);

    // Child 119 speaks first, before child 117.
    const update119 = links.annotate({ sessionUpdate: "tool_call", toolCallId: `${child119}:call_1`, title: "git diff", status: "pending" }, parentSession);
    const update117 = links.annotate({ sessionUpdate: "tool_call", toolCallId: `${child117}:call_2`, title: "git log", status: "pending" }, parentSession);
    const rootUpdate = links.annotate({ sessionUpdate: "tool_call", toolCallId: "call_root", title: "ls", status: "pending" }, parentSession);

    expect(update119._meta?.[ANTIGRAVITY_SUBAGENT_META_KEY]).toEqual({ id: child119, parentToolCallId: "call_119" });
    expect(update117._meta?.[ANTIGRAVITY_SUBAGENT_META_KEY]).toEqual({ id: child117, parentToolCallId: "call_117" });
    expect(rootUpdate._meta).toBeUndefined();
  });

  test("matches a truncated transcript prompt by its leading prefix and ignores another session's sender", () => {
    const appDataDir = makeTempDir();
    const parentSession = "63757cf8-af6d-4875-a63f-95db993e2bd8";
    const childOk = "11111111-1111-4111-8111-111111111111";
    const childForeign = "22222222-2222-4222-8222-222222222222";
    const longPrompt = `${"A".repeat(250)} full prompt tail`;
    writeChildTranscript(appDataDir, childOk, parentSession, `${"A".repeat(220)}...[truncated]`);
    writeChildTranscript(appDataDir, childForeign, "99999999-9999-4999-8999-999999999999", "Other prompt");

    const links = new AntigravitySubagentLinks((childId) => readAntigravitySubagentLaunch(appDataDir, childId));
    links.note({ sessionUpdate: "tool_call", toolCallId: "call_long", name: "invoke_subagent", title: "Run invoke_subagent", status: "in_progress", rawInput: { Prompt: longPrompt } } as acp.SessionUpdate);
    links.note({ sessionUpdate: "tool_call", toolCallId: "call_other", name: "invoke_subagent", title: "Run invoke_subagent", status: "in_progress", rawInput: { Prompt: "Other prompt" } } as acp.SessionUpdate);

    expect(links.resolve(childOk, parentSession)).toBe("call_long");
    expect(links.resolve(childForeign, parentSession)).toBeNull();
    expect(links.resolve("33333333-3333-4333-8333-333333333333", parentSession)).toBeNull();
  });
});
