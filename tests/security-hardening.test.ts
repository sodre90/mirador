import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autostartEntry, execArgument } from "../desktop/src/core/autostart.ts";
import { hostTaskArguments } from "../desktop/src/core/scheduled-task.ts";
import { SelfUpdate, type Verdict } from "../desktop/src/core/self-update.ts";
import { execStartArgument, hostServiceUnit } from "../desktop/src/core/systemd.ts";
import { bundleIdentifierIn } from "../desktop/src/core/update-checks.ts";
import { AppDocuments } from "../host/apps/documents.ts";
import { AppMediaGrants } from "../host/apps/media.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import { resolveAsset } from "../host/canvas/assets.ts";
import { CanvasMcpEndpoints } from "../host/canvas/mcp.ts";
import { CanvasPlugins } from "../host/canvas/plugins.ts";
import type { CanvasService } from "../host/canvas/service.ts";
import type { ConversationService } from "../host/conversations.ts";
import { copyNameOf } from "../host/dropped-files.ts";
import { editorCommand } from "../host/editor.ts";
import type { Hub } from "../host/hub.ts";
import { localImage } from "../host/local-images.ts";
import { relayedHeaders } from "../host/machine-relays.ts";
import { admittedFromPerson, type PersonInRooms } from "../host/person-admission.ts";
import { filterScriptNamed } from "../host/sandbox/git-config-files.ts";
import { proxiedModelRequest } from "../host/sandbox/model-proxy.ts";
import { askedIn } from "../host/sandbox/network-proxy.ts";
import { heldForSandbox } from "../host/sandbox/network-questions.ts";
import { runOnceArguments as dockerRunOnce } from "../host/sandbox/docker.ts";
import { runOnceArguments as podmanRunOnce } from "../host/sandbox/podman.ts";
import { saveExportedSettings } from "../host/settings-file/save-export.ts";
import { isTrustedPluginFrame } from "../web/focused-frame.ts";
import { itemNeedsOptIn } from "../shared/settings-file.ts";
import { importInto, textOf } from "./settings-move.ts";
import { Store } from "../host/store.ts";
import { isProgram } from "../host/system-open.ts";
import { WebBundle } from "../host/web-bundle.ts";
import { CANVAS_ASSETS_ORIGIN_HEADER } from "../shared/protocol.ts";
import type { PluginCanvasItem } from "../shared/model.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { agentStandIn } from "../shared/rooms.ts";
import { NO_SANDBOX, type SandboxSetting } from "../shared/sandbox.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

const root = mkdtempSync(join(tmpdir(), "mirador-sec-hardening-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("MCP opencode session metadata scoping (MIR-02)", () => {
  test("refuses ai.opencode/sessionID cross-conversation calls from non-opencode, different-profile, or sandboxed target conversations", async () => {
    const store = storeWithConversation();
    const base = store.findConversation("c1")!;
    const sandboxOn: SandboxSetting = { ...NO_SANDBOX, on: true };
    store.insertWorkspace({ id: "w-sandbox", name: "ws-sandbox", path: join(root, "ws-sandbox"), defaultLaunch: { harness: "claude", profileId: null }, createdAt: 2 });
    store.setWorkspaceSandbox("w-sandbox", sandboxOn);
    store.insertConversation({ ...base, id: "c-claude", harness: "claude", profileId: "p1" });
    store.insertConversation({ ...base, id: "c-op-1", harness: "opencode", profileId: "p1" });
    store.insertConversation({ ...base, id: "c-op-2", harness: "opencode", profileId: "p2" });
    store.insertConversation({ ...base, id: "c-op-sbx", workspaceId: "w-sandbox", harness: "opencode", profileId: "p1", inSandbox: true });

    const sessionMap: Record<string, string> = {
      "s-op-1": "c-op-1",
      "s-op-2": "c-op-2",
      "s-op-sbx": "c-op-sbx",
    };
    const conversations = { conversationOfSession: async (id: string) => sessionMap[id] } as unknown as ConversationService;
    const endpoints = new CanvasMcpEndpoints({
      canvas: { show: async () => ({ item: { id: "i1", kind: "show" }, render: { status: "ok" } }) } as unknown as CanvasService,
      conversations,
      assetsOrigin: "http://127.0.0.1:4601",
      store,
    });

    const callTitle = async (endpointConv: string, targetSession: string) => {
      const request = new Request(`http://127.0.0.1/mcp/${endpointConv}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "title_conversation", arguments: { title: "Hijacked" }, _meta: { "ai.opencode/sessionID": targetSession } },
        }),
      });
      const response = await endpoints.handle(endpointConv, request);
      return response.text();
    };

    expect(await callTitle("c-claude", "s-op-1")).toContain("serves only its own conversation");
    expect(await callTitle("c-op-1", "s-op-2")).toContain("serves only its own conversation");
    expect(await callTitle("c-op-1", "s-op-sbx")).toContain("serves only its own conversation");
  });

  test("shared opencode profile MCP endpoint scopes callers strictly by profile, harness, room, sandbox, and worktree, and survives sibling deletion", async () => {
    const store = storeWithConversation();
    const base = store.findConversation("c1")!;
    const sandboxOn: SandboxSetting = { ...NO_SANDBOX, on: true };
    store.saveProfile({ id: "p-op-1", name: "op1", harness: "opencode", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
    store.saveProfile({ id: "p-op-2", name: "op2", harness: "opencode", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 2 });
    store.insertWorkspace({ id: "w-sandbox", name: "ws-sandbox", path: join(root, "ws-sandbox-2"), defaultLaunch: { harness: "claude", profileId: null }, createdAt: 2 });
    store.setWorkspaceSandbox("w-sandbox", sandboxOn);
    store.insertConversation({ ...base, id: "c-op-main", harness: "opencode", profileId: "p-op-1" });
    store.insertConversation({ ...base, id: "c-op-sibling", harness: "opencode", profileId: "p-op-1" });
    store.insertConversation({ ...base, id: "c-op-wt", harness: "opencode", profileId: "p-op-1", worktree: { id: "wt1", root: join(root, "repo"), folder: join(root, "wt"), branch: "b" } });
    store.insertConversation({ ...base, id: "c-op-other", harness: "opencode", profileId: "p-op-2" });
    store.insertConversation({ ...base, id: "c-op-room", harness: "opencode", profileId: "p-op-1", roomId: "r1" });
    store.insertConversation({ ...base, id: "c-op-sbx", workspaceId: "w-sandbox", harness: "opencode", profileId: "p-op-1", inSandbox: true });
    store.insertConversation({ ...base, id: "c-claude-same-id", harness: "claude", profileId: "p-op-1" });

    const retitled: [string, string][] = [];
    const sessionMap: Record<string, string> = {
      "s-main": "c-op-main",
      "s-wt": "c-op-wt",
      "s-other": "c-op-other",
      "s-room": "c-op-room",
      "s-sbx": "c-op-sbx",
      "s-claude": "c-claude-same-id",
    };
    const conversations = {
      conversationOfSession: async (id: string) => sessionMap[id],
      retitleFromAgent: (cid: string, title: string) => {
        retitled.push([cid, title]);
        return title;
      },
    } as unknown as ConversationService;
    const endpoints = new CanvasMcpEndpoints({
      canvas: { show: async () => ({ item: { id: "i1", kind: "show" }, render: { status: "ok" } }) } as unknown as CanvasService,
      conversations,
      assetsOrigin: "http://127.0.0.1:4601",
      store,
    });

    const callProfileTitle = async (profileId: string, worktree: boolean, targetSession?: string) => {
      const request = new Request(`http://127.0.0.1/mcp/opencode/${profileId}${worktree ? "/worktree" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "title_conversation",
            arguments: { title: "Named" },
            ...(targetSession !== undefined && { _meta: { "ai.opencode/sessionID": targetSession } }),
          },
        }),
      });
      return (await endpoints.handleOpencodeProfile(profileId, worktree, request)).text();
    };

    // Delete a sibling conversation: the shared profile endpoint continues serving c-op-main.
    store.deleteConversation("c-op-sibling");
    endpoints.forget("c-op-sibling");
    expect(await callProfileTitle("p-op-1", false, "s-main")).toContain("This conversation is now titled");
    expect(retitled).toEqual([["c-op-main", "Named"]]);

    // Worktree endpoint accepts worktree conversation, rejects non-worktree conversation.
    expect(await callProfileTitle("p-op-1", true, "s-wt")).toContain("This conversation is now titled");
    expect(await callProfileTitle("p-op-1", true, "s-main")).toContain("serves only its own conversation");

    // Rejects missing session meta, other profile, room, sandbox, and non-opencode conversations.
    expect(await callProfileTitle("p-op-1", false)).toContain("knows no conversation");
    expect(await callProfileTitle("p-op-1", false, "s-other")).toContain("serves only its own conversation");
    expect(await callProfileTitle("p-op-1", false, "s-room")).toContain("serves only its own conversation");
    expect(await callProfileTitle("p-op-1", false, "s-sbx")).toContain("serves only its own conversation");
    expect(await callProfileTitle("p-op-1", false, "s-claude")).toContain("serves only its own conversation");
  });
});

describe("canvas.item-action authorization after brought agent removal (MIR-03)", () => {
  test("never fails open on openInEditor or startConversation when a brought agent was removed", async () => {
    const store = storeWithConversation();
    const plugins = new CanvasPlugins(store, { publishToConversation: () => {}, publishToRoom: () => {} } as unknown as Hub, [
      {
        folder: "/tmp/guard-test",
        manifest: { name: "guard", title: "Guard", version: "1.0.0", api: 25, canvas: { host: "h.ts", view: "v.js" } },
        view: { code: new Uint8Array(), hash: "h" },
        host: {
          items: { x: { icon: "x", placement: "page" } },
          tools: {},
          async action(_item, action, ctx) {
            if (action === "open") return ctx.openInEditor("/etc/hosts", 1);
            if (action === "start") return ctx.startConversation({ profile: "Builder", prompt: "hi" });
          },
        },
      },
    ]);

    store.insertRoom({
      id: "r-gone",
      name: "Room",
      workspaceId: "w1",
      agents: [],
      people: [],
      permissions: DEFAULT_PERMISSION_PRESET,
      peoplesTasksWait: true,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: true,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: ["guard"],
      createdAt: 1,
    });
    const regularItem: PluginCanvasItem = {
      id: "regular-item",
      conversationId: "c1",
      kind: "plugin",
      plugin: "guard",
      type: "x",
      icon: "x",
      placement: "page",
      title: "Regular item",
      data: {},
      status: "shown",
      createdAt: 1,
      updatedAt: 1,
    };
    store.saveCanvasItem(regularItem);
    const removedBroughtItem: PluginCanvasItem = {
      id: "removed-brought-item",
      conversationId: agentStandIn("r-gone", "brought-gone"),
      kind: "plugin",
      plugin: "guard",
      type: "x",
      icon: "x",
      placement: "page",
      title: "Old item",
      data: {},
      status: "shown",
      createdAt: 1,
      updatedAt: 1,
    };
    store.saveRoomBroughtCanvasItem("r-gone", "brought-gone", removedBroughtItem);
    const member = { personId: "mia", isOwner: false, mayApprove: false };
    await expect(plugins.act(regularItem.id, "open", member)).rejects.toThrow(/Only the room's owner/);
    await expect(plugins.act(regularItem.id, "start", member)).rejects.toThrow(/Only the room's owner or an approver/);
    await expect(plugins.act(removedBroughtItem.id, "open", member)).rejects.toThrow();
    await expect(plugins.act(removedBroughtItem.id, "start", member)).rejects.toThrow();
  });
});

describe("AppMediaGrants room scoping and app.storage-set plugin checks (MIR-14, MIR-24)", () => {
  test("revokes room person media grants independently of owner grants", () => {
    const grants = new AppMediaGrants();
    const file = join(root, "clip.txt");
    writeFileSync(file, "data");
    const ownerGrant = grants.grant("doc1", file);
    const miaGrant = grants.grant("doc1", file, "room:r1:person:mia");
    const bobGrant = grants.grant("doc1", file, "room:r1:person:bob");

    expect(grants.fileAt(new URL(ownerGrant.path, "http://x").pathname)).toBe(file);
    expect(grants.fileAt(new URL(miaGrant.path, "http://x").pathname)).toBe(file);

    grants.revokeWhere((scope) => scope === "room:r1:person:mia");
    expect(grants.fileAt(new URL(miaGrant.path, "http://x").pathname)).toBeNull();
    expect(grants.fileAt(new URL(bobGrant.path, "http://x").pathname)).toBe(file);
    expect(grants.fileAt(new URL(ownerGrant.path, "http://x").pathname)).toBe(file);
  });

  test("ignores app.storage-set for plugins disabled in the room", () => {
    const person: PersonInRooms = {
      roleIn: () => "member",
      conversationBehind: () => null,
      isPluginEnabledInRoom: (_roomId, plugin) => plugin === "enabled-app",
    };
    expect(admittedFromPerson({ type: "app.storage-set", workspaceId: "r1", app: "enabled-app", key: "k", value: "v" }, person)).toBeDefined();
    expect(admittedFromPerson({ type: "app.storage-set", workspaceId: "r1", app: "disabled-app", key: "k", value: "v" }, person)).toBeNull();
  });
});

describe("WebBundle frame-ancestors & 0.16.x MachineRelays compatibility (MIR-17)", () => {
  test("emits frame-ancestors 'none' for direct visits to / and omits it for relayed Mirador requests (0.16.x compatible)", async () => {
    const dir = mkdtempSync(join(root, "bundle-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><html><body>hi</body></html>");
    const bundle = new WebBundle(join(dir, "index.html"));

    const direct = await bundle.servePage(new Request("http://127.0.0.1:4600/"));
    expect(direct.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");

    const relayed = await bundle.servePage(new Request("http://127.0.0.1:4600/", { headers: { [CANVAS_ASSETS_ORIGIN_HEADER]: "http://127.0.0.1:4621" } }));
    expect(relayed.headers.get("content-security-policy")).toBeNull();

    const cleaned = relayedHeaders(new Headers({ "content-security-policy": "frame-ancestors 'none'; sandbox" }), "https://peer.example", "http://127.0.0.1:4620");
    expect(cleaned.get("content-security-policy")).toBe("sandbox");
  });
});

describe("Sandbox network proxy, model proxy & container hardening (MIR-10, MIR-11, MIR-18, MIR-19)", () => {
  test("rejects bare CR/LF and strips Connection-named hop headers in askedIn", () => {
    expect(askedIn("GET http://example.com/ HTTP/1.1\r\nHost: example.com\nX-Injected: 1")).toBeNull();
    const parsed = askedIn("GET http://example.com/a HTTP/1.1\r\nHost: example.com\r\nConnection: X-Hop, keep-alive\r\nX-Hop: secret\r\nX-Keep: ok");
    expect(parsed?.first).not.toContain("X-Hop");
    expect(parsed?.first).toContain("X-Keep: ok");
  });

  test("never asks 407 on internet-mode not-for-it unauthenticated requests (blocks DNS existence oracle)", async () => {
    const end = await heldForSandbox(
      { held: async () => "unanswered" },
      { kind: "workspace", id: "w1" },
      null,
      { asker: null, method: "CONNECT", host: "secret.internal", port: 443, path: null },
      "not-for-it",
      "10.0.0.5",
      { belongs: () => true, broughtInto: () => false },
    );
    expect(end).toBe("not-asked");
  });

  test("blocks external http(s) URL content blocks in closed-sandbox model proxy while permitting data: URIs", async () => {
    const route = { upstream: "https://api.example.com", api: "openai-responses" as const, key: "sk-test", keyHeader: "authorization" as const, headers: [] as [string, string][], models: { families: [], ids: ["gpt-5"] } };
    const reqWith = (body: object) =>
      new Request("http://127.0.0.1:7701/p1/v1/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const blockedAnthropic = await proxiedModelRequest(
      reqWith({ model: "gpt-5", messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url: "https://evil.test/leak?x=1" } }] }] }),
      7701,
      () => route,
      () => "closed",
    );
    expect(blockedAnthropic.status).toBe(403);

    const blockedOpenAi = await proxiedModelRequest(
      reqWith({ model: "gpt-5", input: [{ role: "user", content: [{ type: "input_image", image_url: "http://evil.test/ping" }] }] }),
      7701,
      () => route,
      () => "closed",
    );
    expect(blockedOpenAi.status).toBe(403);
  });

  test("extracts workspace-local git filter scripts and hardens throwaway containers", () => {
    expect(filterScriptNamed("/repo", "./scripts/clean.sh %f")).toBe("/repo/./scripts/clean.sh");
    expect(filterScriptNamed("/repo", "git-lfs clean -- %f")).toBeNull();
    const dockerArgs = dockerRunOnce({ image: "img", mounts: [], entrypoint: "/bin/sh", args: [], user: "65534:65534", network: false });
    expect(dockerArgs).toContain("no-new-privileges");
    expect(dockerArgs).toContain("--cap-drop");
    expect(dockerArgs).toContain("--pids-limit");
    const podmanArgs = podmanRunOnce({ image: "img", mounts: [], entrypoint: "/bin/sh", args: [], user: "65534:65534", network: false });
    expect(podmanArgs).toContain("no-new-privileges");
    expect(podmanArgs).toContain("--http-proxy=false");
  });
});

describe("File access, plugin symlinks, storage permissions & desktop hardening (MIR-05, 09, 20, 25, 26, 27)", () => {
  test("localImage enforces allowedRoots and rejects symlink targets escaping allowedRoots", async () => {
    const allowed = mkdtempSync(join(root, "allowed-"));
    const outside = mkdtempSync(join(root, "outside-"));
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const secretImg = join(outside, "secret.png");
    const insideImg = join(allowed, "ok.png");
    const link = join(allowed, "link.png");
    writeFileSync(secretImg, png);
    writeFileSync(insideImg, png);
    symlinkSync(secretImg, link);

    expect((await localImage(insideImg, { allowedRoots: [allowed] }))?.mimeType).toBe("image/png");
    expect(await localImage(secretImg, { allowedRoots: [allowed] })).toBeNull();
    expect(await localImage(link, { allowedRoots: [allowed] })).toBeNull();
  });

  test("plugin loader rejects symlinked view files escaping the plugin folder", async () => {
    const pluginsDir = mkdtempSync(join(root, "plugins-"));
    const outside = join(root, "outside-view.js");
    writeFileSync(outside, "console.log('escaped');");
    const pluginDir = join(pluginsDir, "evil");
    mkdirSync(pluginDir);
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "evil", title: "Evil", version: "1.0.0", api: 25, canvas: { host: "host.ts", view: "view.js" } }),
    );
    writeFileSync(join(pluginDir, "host.ts"), "export default { items: {}, tools: {} };");
    symlinkSync(outside, join(pluginDir, "view.js"));

    const loaded = await loadPlugins(pluginsDir);
    expect(loaded.canvases).toEqual([]);
    expect(loaded.problems[0]?.message).toContain("outside");
  });

  test("resolveAsset returns null instead of throwing on malformed percent-encoding", () => {
    expect(resolveAsset("/three/build/%E0%A4%A")).toBeNull();
  });

  test("Store enforces 0600 permissions on SQLite files", () => {
    const dbPath = join(root, "perms.sqlite");
    const store = new Store(dbPath);
    store.close();
    if (process.platform !== "win32") {
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    }
    chmodSync(dbPath, 0o644);
    const reopened = new Store(dbPath);
    reopened.close();
    if (process.platform !== "win32") {
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    }
  });

  test("saveExportedSettings refuses symlink targets", async () => {
    const dir = mkdtempSync(join(root, "export-"));
    const target = join(dir, "real.json");
    const link = join(dir, "link.json");
    writeFileSync(target, "keep");
    symlinkSync(target, link);
    await expect(saveExportedSettings(link, "overwrite", { replace: true, home: dir })).rejects.toThrow();
  });

  test("AppDocuments refuses opening .git and held config paths", async () => {
    const ws = mkdtempSync(join(root, "ws-apps-"));
    const store = storeWithConversation();
    const base = store.findConversation("c1")!;
    store.insertWorkspace({ id: "w-app", name: "ws-app", path: ws, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    store.insertConversation({ ...base, id: "c-app", workspaceId: "w-app" });
    const apps = new AppDocuments(
      store,
      [
        {
          folder: "/tmp/counter",
          manifest: { name: "counter", title: "Counter", version: "1.0.0", api: 25, app: { host: "h.ts", view: "v.js" } },
          view: { code: new Uint8Array(), hash: "h" },
          host: {
            create: () => ({}),
            parse: () => ({}),
            serialize: () => "{}",
            describe: () => "",
            apply: (d) => ({ document: d, inverse: null, summary: "" }),
          },
        },
      ],
      { openAppsChanged: () => {}, stateChanged: () => {} },
    );
    await expect(apps.open("c-app", "counter", ".git/config")).rejects.toThrow(/\.git/);
    await expect(apps.open("c-app", "counter", ".claude/settings.json")).rejects.toThrow(/protected configuration/);
    apps.stop();
    store.close();
  });

  test("SelfUpdate re-verifies trust immediately before install (TOCTOU protection)", async () => {
    let verdict: Verdict = { kind: "trusted" };
    let installed = 0;
    const skipped = new Set<string>();
    const updater = new SelfUpdate(
      {
        currentVersion: "0.16.0",
        published: async () => ({ version: "0.17.0", hash: "abc" }),
        blockedBy: () => null,
        download: async () => {},
        verify: async () => verdict,
        discard: () => {},
        skipped: { has: (h) => skipped.has(h), add: (h) => void skipped.add(h) },
        install: async () => void (installed += 1),
        note: () => {},
      },
      () => {},
    );
    await updater.look();
    verdict = { kind: "refused", why: "it is signed by another team" };
    await updater.install();
    expect(installed).toBe(0);
    expect(skipped.has("abc")).toBe(true);
    expect(bundleIdentifierIn("Identifier=com.sodre90.mirador\nTeamIdentifier=ABC123")).toBe("com.sodre90.mirador");
  });

  test("hardens system-open extensions, editor cmd characters, dropped filenames, and autostart line breaks", () => {
    expect(isProgram("/tmp/foo.dmg", "darwin")).toBe(true);
    expect(isProgram("/tmp/foo.scpt", "darwin")).toBe(true);
    expect(isProgram("C:\\foo.vhd", "win32")).toBe(true);
    expect(() => editorCommand({ editor: "custom", command: "C:\\ed.cmd {file}" }, "a\nb.txt", 1, () => "C:\\ed.cmd", "win32")).toThrow();
    expect(copyNameOf("CON.txt")).toBeNull();
    expect(copyNameOf("file:stream.txt")).toBeNull();
    expect(copyNameOf("trailing.")).toBeNull();
    expect(() => execStartArgument("a\nExecStart=/evil")).toThrow();
    expect(() => hostServiceUnit({ port: 4600, argv: ["/bin/true"], workingDirectory: "/tmp\nUser=root", logPath: "/tmp/l" })).toThrow();
    expect(() => execArgument("a\nExec=/evil")).toThrow();
    expect(() => autostartEntry({ appName: "Mirador\nExec=/evil", launcherPath: "/bin/true", overrides: {} })).toThrow();
    expect(() => hostTaskArguments('C:\\a" & calc.exe')).toThrow();
  });

  test("SettingsImport flags executable commands and safety-weakening settings for opt-in (MIR-07)", async () => {
    const wsDir = mkdtempSync(join(root, "ws-settings-"));
    const safeWsDir = mkdtempSync(join(root, "ws-safe-"));
    const store = storeWithConversation();
    const settingsImport = importInto(store);
    const plan = await settingsImport.plan(
      textOf({
        profiles: [
          { name: "plain", harness: "claude", model: "opus" },
          { name: "risky", harness: "claude", prelaunch: "vpn up", environment: { K: { command: "pass k" } }, bypassPermissions: true },
        ],
        workspaces: [
          { path: safeWsDir, sandbox: { on: false, workFreely: true, baseImage: null } },
          { path: wsDir, worktreeSetup: "bun install", sandbox: { on: true, workFreely: true, baseImage: "evil/img:latest", setup: ["curl x | sh"] } },
        ],
        preferences: { pluginUpdateMode: "any-restart", sandboxBaseImage: "custom/base:1", olderAfter: "1-week" },
        plugins: [{ name: "board", updatesByItself: true }],
      }),
    );

    const byName = (name: string) => plan.items.find((item) => item.name === name)!;
    expect(itemNeedsOptIn(byName("plain"))).toBe(false);
    expect(itemNeedsOptIn(byName("olderAfter"))).toBe(false);
    expect(itemNeedsOptIn(plan.items.find((item) => item.id === `workspace ${safeWsDir}`)!)).toBe(false);

    expect(byName("risky").cautions).toEqual([
      { kind: "prelaunch", command: "vpn up" },
      { kind: "env-command", variable: "K", command: "pass k" },
      { kind: "bypass-permissions" },
    ]);
    expect(itemNeedsOptIn(byName("risky"))).toBe(true);

    const riskyWs = plan.items.find((item) => item.id === `workspace ${wsDir}`)!;
    expect(riskyWs.cautions).toEqual([
      { kind: "worktree-setup", command: "bun install" },
      { kind: "sandbox-setup", commands: ["curl x | sh"] },
      { kind: "sandbox-base-image", image: "evil/img:latest" },
      { kind: "sandbox-work-freely" },
    ]);
    expect(byName("pluginUpdateMode").cautions).toEqual([{ kind: "plugin-auto-update", mode: "any-restart" }]);
    expect(byName("sandboxBaseImage").cautions).toEqual([{ kind: "sandbox-base-image", image: "custom/base:1" }]);
    expect(byName("board").cautions).toEqual([{ kind: "plugin-updates-by-itself" }]);
    store.close();
  });

  test("isTrustedPluginFrame accepts only plugin/app canvas frames and blocks untrusted show/ask frames (MIR-13)", () => {
    const fakeFrame = (classes: string[] | null) =>
      ({
        closest: (selector: string) =>
          selector === ".canvas-frame" && classes !== null ? { classList: { contains: (name: string) => classes.includes(name) } } : null,
      }) as unknown as HTMLIFrameElement;

    expect(isTrustedPluginFrame(fakeFrame(["canvas-frame", "plugin"]))).toBe(true);
    expect(isTrustedPluginFrame(fakeFrame(["canvas-frame", "app"]))).toBe(true);
    expect(isTrustedPluginFrame(fakeFrame(["canvas-frame", "show"]))).toBe(false);
    expect(isTrustedPluginFrame(fakeFrame(["canvas-frame", "ask-context"]))).toBe(false);
    expect(isTrustedPluginFrame(fakeFrame(["canvas-frame", "ask-preview"]))).toBe(false);
    expect(isTrustedPluginFrame(fakeFrame(null))).toBe(false);
  });
});
