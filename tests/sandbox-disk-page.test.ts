import { expect, test } from "bun:test";
import type { KeptUse } from "../shared/sandbox-disk.ts";
import { keptName, nameOfSandboxIn, sizeText, usedByText } from "../web/SandboxDiskSettings.tsx";

const nameOf = nameOfSandboxIn([{ id: "w1", name: "Project" }], [{ id: "w1", name: "Design review" }]);
const NOTHING: KeptUse = { sandboxes: [], profileIds: [], everySandbox: false, toolInstalls: false };

test("a sandbox is named by its room or its workspace, and one that is gone by nothing", () => {
  expect(nameOf({ kind: "workspace", id: "w1" })).toBe("Project");
  expect(nameOf({ kind: "room", id: "w1" })).toBe("Design review");
  expect(nameOf({ kind: "room", id: "gone" })).toBeNull();
});

test("sizes are in megabytes, and in gigabytes from a thousand megabytes on", () => {
  expect(sizeText(82_700_000)).toBe("82.7 MB");
  expect(sizeText(999_000_000)).toBe("999 MB");
  expect(sizeText(1_300_900_000)).toBe("1.3 GB");
});

test("each thing kept is named as its owner knows it", () => {
  expect(keptName({ kind: "base-image", name: "mirador-sandbox-base:abc", current: true }, nameOf)).toBe("Mirador's base image");
  expect(keptName({ kind: "base-image", name: "mirador-sandbox-base:old", current: false }, nameOf)).toBe("An earlier version of Mirador's base image");
  expect(keptName({ kind: "setup-image", name: "mirador-setup:workspace-w1-1a2b", owner: { kind: "workspace", id: "w1" } }, nameOf)).toBe("Image built by the setup commands of Project");
  expect(keptName({ kind: "setup-image", name: "mirador-setup:room-gone-1a2b", owner: { kind: "room", id: "gone" } }, nameOf)).toBe("Image built by the setup commands of a room or workspace that's gone");
  expect(keptName({ kind: "setup-image", name: "mirador-setup:odd", owner: null }, nameOf)).toBe("Image built by the setup commands of a room or workspace that's gone");
  expect(keptName({ kind: "pulled-image", name: "docker.io/library/node:22-bookworm-slim" }, nameOf)).toBe("node:22-bookworm-slim");
  expect(keptName({ kind: "pulled-image", name: "ghcr.io/team/own:2" }, nameOf)).toBe("ghcr.io/team/own:2");
  expect(keptName({ kind: "tool", folder: "claude-2.1.330", tool: { kind: "claude", version: "2.1.330" } }, nameOf)).toBe("Claude Code 2.1.330");
  expect(keptName({ kind: "tool", folder: "something-else", tool: null }, nameOf)).toBe("something-else");
});

test("what uses something kept is listed by name, leaving out sandboxes and profiles the page doesn't know", () => {
  const profiles = [{ id: "p1", name: "Claude" }];
  const everyUse: KeptUse = { sandboxes: [{ kind: "workspace", id: "w1" }, { kind: "room", id: "gone" }], profileIds: ["p1", "gone"], everySandbox: true, toolInstalls: true };
  expect(usedByText(everyUse, nameOf, profiles)).toBe("Used by every sandbox, Project, Claude, and installs of the agents' programs");
  expect(usedByText({ ...NOTHING, toolInstalls: true }, nameOf, profiles)).toBe("Used by installs of the agents' programs");
  expect(usedByText({ ...NOTHING, sandboxes: [{ kind: "room", id: "gone" }] }, nameOf, profiles)).toBe("Nothing uses it");
  expect(usedByText(NOTHING, nameOf, profiles)).toBe("Nothing uses it");
});
