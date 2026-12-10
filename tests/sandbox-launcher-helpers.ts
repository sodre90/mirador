import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { NO_REACH, roomSandbox, type ImageSetup, type SandboxNotReadyWhy, type SandboxSetup } from "../shared/sandbox.ts";
import { ANTHROPIC_API, CLAUDE_FAMILIES } from "../host/sandbox/model-proxy.ts";
import type { AgentInSandbox, SandboxHost } from "../host/sandbox/sandboxes.ts";
import { UNWATCHED } from "./unwatched-network.ts";

export const SANDBOX_TEST_KEY = "sk-ant-the-profiles-own-key-5678";
export const SANDBOX_TEST_ROOM = roomSandbox("room-1");

export function sandboxRepository(scratch: string) {
  const folder = join(scratch, `workspace-${crypto.randomUUID()}`);
  mkdirSync(folder);
  Bun.spawnSync(["git", "init", "-q", folder]);
  return realpathSync.native(folder);
}

export function sandboxHostFor(scratch: string, workspace: string, baseImage: string | null = null, imageSetup: ImageSetup | null = null) {
  const setups: SandboxSetup[] = [];
  const host: SandboxHost = {
    dataDir: join(scratch, `data-${crypto.randomUUID()}`),
    workspaceOf: () => workspace,
    canvasOf: () => ({ belongs: () => true, tokenOf: () => "token", handle: () => new Response("canvas") }),
    atWork: () => ({ agents: ["builder"], conversationIds: [] }),
    setupChanged: (_, setup) => setups.push(setup),
    baseImageOf: () => baseImage,
    imageSetupOf: () => imageSetup,
    lookAtImageFile: () => {},
    heldChanged: () => {},
    foldersOf: () => [],
    reachOf: () => NO_REACH,
    keepsCachesOf: () => false,
    networkWatchOf: () => UNWATCHED,
    otherSandboxes: () => ({ workspaces: [], writableFolders: [], writableFoldersOn: [], foldersLeft: [] }),
    agentsVmChanged: () => {},
    runtimeChanged: () => {},
    places: { home: "/nonexistent-home", dataDir: join(scratch, "mirador-data"), checkout: "/nonexistent-checkout", computersOwn: [] },
  };
  return { host, setups };
}

export const sandboxAgentIn = (workspace: string, changes: Partial<AgentInSandbox> = {}): AgentInSandbox => ({
  owner: SANDBOX_TEST_ROOM,
  allowsSharedKernel: true,
  profileId: "builder",
  kind: { harness: "claude", keyVariable: "ANTHROPIC_API_KEY" },
  version: "2.1.330",
  workingDirectory: workspace,
  given: { ANTHROPIC_API_KEY: SANDBOX_TEST_KEY, DEPLOY_TARGET: "staging" },
  routes: [{ upstream: ANTHROPIC_API, api: "anthropic-messages", key: SANDBOX_TEST_KEY, keyHeader: "x-api-key", headers: [], models: { families: CLAUDE_FAMILIES, ids: [] } }],
  agent: ["/usr/local/bin/bun", "/checkout/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"],
  ...changes,
});

export const notReady = (why: Partial<SandboxNotReadyWhy>) => ({ problem: { code: "sandbox-not-ready", why } });
export const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
export const valuesAfter = (args: string[], flag: string) => args.flatMap((arg, index) => (args[index - 1] === flag ? [arg] : []));
