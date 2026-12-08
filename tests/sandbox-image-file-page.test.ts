import { expect, test } from "bun:test";
import type { Conversation, Workspace } from "../shared/model.ts";
import type { Room, RoomAgent } from "../shared/rooms.ts";
import { NO_SANDBOX, roomSandbox, workspaceSandbox, type SandboxSetting } from "../shared/sandbox.ts";
import type { SandboxImage, SandboxImageFile } from "../shared/sandbox-file.ts";
import { startingAfreshOnDefaultBaseImage } from "../web/sandbox-starts-afresh.ts";
import { imageFileOfSandbox } from "../web/SandboxImageFile.tsx";

const SANDBOX_ON: SandboxSetting = { on: true, workFreely: true, allowsSharedKernel: false, network: "closed", alsoReaches: [], baseImage: null, setup: [], env: {}, keepsCaches: true };
const jdk: SandboxImage = { baseImage: null, setup: ["apt-get install -y openjdk-17-jdk"], env: {} };

const file: SandboxImageFile = { workspaceId: "w1", path: "/work/project/mirador-sandbox.json", read: { image: jdk }, approved: null, kept: null };
const workspace = (sandbox: SandboxSetting) => ({ id: "w1", sandbox }) as Workspace;
const agent = (conversationId: string, details: Partial<RoomAgent> = {}) => ({ conversationId, answering: null, ...details }) as RoomAgent;
const room = (id: string, sandbox: SandboxSetting, agents: RoomAgent[]) => ({ id, workspaceId: "w1", sandbox, agents }) as Room;
const conversation = (id: string, details: Partial<Conversation>) => ({ id, workspaceId: "w1", acpSessionId: "session", status: "idle", ...details }) as Conversation;

const state = {
  workspaces: [workspace(SANDBOX_ON)],
  rooms: [
    room("same-image", { ...SANDBOX_ON, setup: [...jdk.setup] }, [agent("r-same")]),
    room("own-image", { ...SANDBOX_ON, setup: ["apt-get install -y make"] }, [agent("r-working"), agent("r-answering", { answering: "m1" }), agent("r-idle")]),
    room("off", NO_SANDBOX, [agent("r-off")]),
  ],
  conversations: [conversation("in-sandbox", { inSandbox: true }), conversation("outside", {}), conversation("not-started", { inSandbox: true, acpSessionId: null })],
  roomConversations: [
    conversation("r-same", { roomId: "same-image" }),
    conversation("r-working", { roomId: "own-image" }),
    conversation("r-answering", { roomId: "own-image", acpSessionId: null }),
    conversation("r-idle", { roomId: "own-image", acpSessionId: null }),
    conversation("r-off", { roomId: "off" }),
  ],
  sandboxImageFiles: [file],
};

test("building a file's image starts afresh the conversations at work in the sandboxes it would change, of the workspace and its rooms", () => {
  expect(imageFileOfSandbox(state, workspaceSandbox("w1"))).toMatchObject({ running: { setup: [] }, waiting: jdk, buildStartsAfresh: 3, keptStartsAfresh: 0 });
  expect(imageFileOfSandbox({ ...state, sandboxImageFiles: [{ ...file, kept: jdk }] }, workspaceSandbox("w1"))).toMatchObject({
    running: { setup: [] },
    waiting: null,
    buildStartsAfresh: 0,
    keptStartsAfresh: 3,
  });
});

test("a sandbox that already runs on the file's image has nothing waiting, and one that is off has no file unless conversations still run in it", () => {
  expect(imageFileOfSandbox({ ...state, sandboxImageFiles: [{ ...file, approved: jdk }] }, roomSandbox("own-image"))).toMatchObject({ running: jdk, waiting: null, buildStartsAfresh: 0 });
  expect(imageFileOfSandbox(state, roomSandbox("off"))).toBeNull();
  expect(imageFileOfSandbox({ ...state, workspaces: [workspace(NO_SANDBOX)], conversations: [] }, workspaceSandbox("w1"))).toBeNull();
  expect(imageFileOfSandbox({ ...state, workspaces: [workspace(NO_SANDBOX)] }, workspaceSandbox("w1"))).toMatchObject({ running: { setup: [] }, waiting: jdk, buildStartsAfresh: 3 });
});

test("a new default base image starts afresh the conversations at work in the sandboxes that name no base image of their own", () => {
  const namingItsOwn = {
    ...state,
    rooms: [...state.rooms, room("named-base", { ...SANDBOX_ON, baseImage: "team/own:2" }, [agent("r-named")])],
    roomConversations: [...state.roomConversations, conversation("r-named", { roomId: "named-base" })],
  };
  expect(startingAfreshOnDefaultBaseImage(namingItsOwn)).toBe(4);
  expect(startingAfreshOnDefaultBaseImage({ ...state, sandboxImageFiles: [{ ...file, approved: { ...jdk, baseImage: "eclipse-temurin:17" } }] })).toBe(0);
});
