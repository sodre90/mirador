import { expect, test } from "bun:test";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { newShareKey } from "../host/share-keys.ts";
import { Store } from "../host/store.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import type { Room } from "../shared/rooms.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";

const NOW = 1_000_000;

function room(id: string, shares: Room["shares"]): Room {
  return {
    id,
    name: id,
    workspaceId: "w1",
    agents: [],
    permissions: "ask-everything",
    people: [],
    peoplesTasksWait: true,
    claudeSetup: ALL_OF_CLAUDE_SETUP,
    agentsReadGuests: true,
    membersBringAgents: false,
    broughtAgentsFollowPermissions: false,
    sandbox: NO_SANDBOX,
    plugins: [],
    createdAt: 1,
    ...(shares && { shares }),
  };
}

test("a share's key is Ed25519, its public half 32 bytes of base64url and its private half PKCS #8 the public half comes from", () => {
  const { publicKey, privateKey } = newShareKey();
  expect(publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const derived = createPublicKey(createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" })).export({ format: "jwk" });
  expect(derived).toMatchObject({ kty: "OKP", crv: "Ed25519", x: publicKey });
});

test("the live share keys are those of shares that haven't ended and of rooms shares became that browsers read on in, with their private halves", () => {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: "/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  const keys = { forever: newShareKey(), untilLater: newShareKey(), ended: newShareKey(), becameARoom: newShareKey() };
  store.insertRoom(room("forever", { conversationId: "c1", visibility: "steps", expiresAt: null }));
  store.insertRoom(room("untilLater", { conversationId: "c2", visibility: "steps", expiresAt: NOW + 1 }));
  store.insertRoom(room("ended", { conversationId: "c3", visibility: "steps", expiresAt: NOW }));
  store.insertRoom(room("becameARoom", undefined));
  Object.entries(keys).forEach(([roomId, key]) => store.setShareKey(roomId, key));
  expect(store.liveShareKeys(NOW)).toEqual([
    { roomId: "becameARoom", ...keys.becameARoom },
    { roomId: "forever", ...keys.forever },
    { roomId: "untilLater", ...keys.untilLater },
  ]);
  expect(store.shareWithKey(keys.becameARoom.publicKey)?.id).toBe("becameARoom");
  store.forgetShareKey("becameARoom");
  expect(store.shareWithKey(keys.becameARoom.publicKey)).toBeUndefined();
});

test("a share readable for a while that became a room keeps its key live past that while, for the browsers that read on in it", () => {
  const store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: "/project", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  const key = newShareKey();
  store.insertRoom(room("untilLater", { conversationId: "c1", visibility: "steps", expiresAt: NOW + 1 }));
  store.setShareKey("untilLater", key);
  store.convertShare("untilLater", { conversationId: "c1", visibility: "steps", throughSeq: 0, text: "", title: "Plan", pages: [], inRoom: false });
  expect(store.liveShareKeys(NOW + 2)).toEqual([{ roomId: "untilLater", ...key }]);
});
