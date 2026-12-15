import { describe, expect, test } from "bun:test";
import { ProfileService } from "../host/profiles.ts";
import { environmentForSandbox, profileSandboxBlocker } from "../host/sandbox/sandbox-control.ts";
import { setupTokenCaught } from "../host/sandbox/sandbox-sign-in.ts";
import { Store } from "../host/store.ts";
import { MASKED_SECRET } from "../host/terminals.ts";
import type { HostProblem } from "../shared/host-problems.ts";
import type { ConversationEvent, Profile, StoredEvent } from "../shared/model.ts";
import { NO_ENVIRONMENT_CHOICES } from "../shared/room-agent-setup.ts";
import { wantsSandboxSignIn, type SandboxBlocker } from "../shared/sandbox.ts";
import { buildTimeline } from "../shared/timeline.ts";
import { en } from "../web/i18n/en/index.ts";
import { de } from "../web/i18n/de/index.ts";
import { es } from "../web/i18n/es/index.ts";
import { hu } from "../web/i18n/hu/index.ts";
import { zh } from "../web/i18n/zh/index.ts";
import { isSubscriptionSandboxBlocker, roomProfileToSignIn, workspaceSandboxCheckKey } from "../web/workspace-sandbox-check.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import { messageLeftForSandboxSignIn } from "../shared/try-again.ts";

const TOKEN = `sk-ant-oat01-${"x".repeat(40)}`;

const claude: Profile = { id: "p1", name: "Claude Personal", harness: "claude", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 };

const signsInElsewhere = (how: "subscription" | "bedrock"): SandboxBlocker => ({ kind: "agent-signs-in-elsewhere", agent: "Claude Personal", how });

const refused = (blocker: SandboxBlocker, code: "sandbox-not-ready" | "workspace-sandbox-not-ready" = "sandbox-not-ready"): HostProblem => ({ code, why: { kind: "blocked", blocker } });

const refusedTurn = (problem: HostProblem): ConversationEvent => ({ type: "error", message: "The sandbox can't run it.", problem, endsTurn: true });

function stored(events: ConversationEvent[]): StoredEvent[] {
  return events.map((event, index) => ({ seq: index + 1, at: (index + 1) * 1000, event }));
}

describe("the environment a profile's agent gets in a sandbox", () => {
  test("a Claude subscription gets the token kept for sandboxes", () => {
    expect(environmentForSandbox(claude, { ANTHROPIC_BASE_URL: "https://models.example" }, TOKEN)).toEqual({ ANTHROPIC_BASE_URL: "https://models.example", CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  });

  test("a key of its own, another cloud, another agent kind or no token kept leave it as it is", () => {
    expect(environmentForSandbox(claude, { ANTHROPIC_API_KEY: "key" }, TOKEN)).toEqual({ ANTHROPIC_API_KEY: "key" });
    expect(environmentForSandbox(claude, { CLAUDE_CODE_USE_BEDROCK: "1" }, TOKEN)).toEqual({ CLAUDE_CODE_USE_BEDROCK: "1" });
    expect(environmentForSandbox({ ...claude, harness: "pi" }, {}, TOKEN)).toEqual({});
    expect(environmentForSandbox(claude, {}, null)).toEqual({});
  });

  test("a Claude subscription can't run in a sandbox until its token is kept", () => {
    expect(profileSandboxBlocker(claude, NO_ENVIRONMENT_CHOICES, null)).toEqual(signsInElsewhere("subscription"));
    expect(profileSandboxBlocker(claude, NO_ENVIRONMENT_CHOICES, TOKEN)).toBeNull();
    expect(profileSandboxBlocker({ ...claude, environment: "CLAUDE_CODE_USE_BEDROCK=1" }, NO_ENVIRONMENT_CHOICES, TOKEN)).toEqual(signsInElsewhere("bedrock"));
  });
});

describe("the token `claude setup-token` prints", () => {
  test("is caught and masked, and the output around it shows", () => {
    const caught: string[] = [];
    expect(setupTokenCaught((token) => caught.push(token)).masked(`Your token:\r\n${TOKEN}\r\nStore it safely.`, true)).toEqual({ shown: `Your token:\r\n${MASKED_SECRET}\r\nStore it safely.`, held: "" });
    expect(caught).toEqual([TOKEN]);
  });

  test("waits for the output after it where it may go on there, and is caught whole once it ends", () => {
    const caught: string[] = [];
    const secret = setupTokenCaught((token) => caught.push(token));
    const first = secret.masked(`Token: ${TOKEN.slice(0, 30)}`, true);
    expect(first).toEqual({ shown: "Token: ", held: TOKEN.slice(0, 30) });
    expect(caught).toEqual([]);
    expect(secret.masked(`${first.held}${TOKEN.slice(30)}\r\n`, true)).toEqual({ shown: `${MASKED_SECRET}\r\n`, held: "" });
    expect(caught).toEqual([TOKEN]);
  });

  test("the start of a token's lead waits too, and nothing waits once the program ends", () => {
    const caught: string[] = [];
    const secret = setupTokenCaught((token) => caught.push(token));
    expect(secret.masked("Token: sk-an", true)).toEqual({ shown: "Token: ", held: "sk-an" });
    expect(secret.masked(`Token: ${TOKEN}`, false)).toEqual({ shown: `Token: ${MASKED_SECRET}`, held: "" });
    expect(caught).toEqual([TOKEN]);
    expect(secret.masked("Bye.", true)).toEqual({ shown: "Bye.", held: "" });
  });
});

describe("the token `claude setup-token` prints, as Windows' console passes it on", () => {
  /** As it wrote them between two pieces of a token, its modes' end ahead of the second piece only at times. */
  const TITLE_AND_CURSOR_SHOWN = "\x1b]0;C:\\tools\\claude.exe\x07\x1b[?25h";
  const MODES_ENDED = "\x1b[?9001l\x1b[?1004l";

  const signIn = (platform: NodeJS.Platform) => {
    const caught: string[] = [];
    return { caught, secret: setupTokenCaught((token) => caught.push(token), platform) };
  };

  /** All that shows of the output, read in two pieces cut there or whole where no cut is given, and the tokens caught. */
  function read(output: string, platform: NodeJS.Platform, cut = output.length) {
    const { caught, secret } = signIn(platform);
    const first = secret.masked(output.slice(0, cut), cut < output.length);
    const second = secret.masked(first.held + output.slice(cut), false);
    return { shown: first.shown + second.shown, caught };
  }

  test("is caught whole where a title or modes come between two pieces of it, and they show after it", () => {
    for (const between of [TITLE_AND_CURSOR_SHOWN, TITLE_AND_CURSOR_SHOWN + MODES_ENDED, "\x1b]2;signing in\x1b\\"]) {
      for (let cut = 1; cut < TOKEN.length; cut++) {
        const { caught, secret } = signIn("win32");
        const first = secret.masked(`Token: ${TOKEN.slice(0, cut)}${between}`, true);
        expect(first).toEqual({ shown: "Token: ", held: `${TOKEN.slice(0, cut)}${between}` });
        expect(secret.masked(`${first.held}${TOKEN.slice(cut)}\r\n`, true)).toEqual({ shown: `${MASKED_SECRET}${between}\r\n`, held: "" });
        expect(caught).toEqual([TOKEN]);
      }
    }
  });

  test("is caught whole at every cut of the output, inside a sequence too, and what comes before it shows before it", () => {
    const between = TITLE_AND_CURSOR_SHOWN + MODES_ENDED;
    const output = `${between}Token: ${between}${TOKEN.slice(0, 20)}${between}${TOKEN.slice(20)}\r\nBye.`;
    for (let cut = 0; cut <= output.length; cut++) {
      expect(read(output, "win32", cut)).toEqual({ shown: `${between}Token: ${between}${MASKED_SECRET}${between}\r\nBye.`, caught: [TOKEN] });
    }
  });

  test("is caught and masked where a sequence, whole or cut short, ends all the output there is", () => {
    expect(read(`${TOKEN}${TITLE_AND_CURSOR_SHOWN}`, "win32")).toEqual({ shown: `${MASKED_SECRET}${TITLE_AND_CURSOR_SHOWN}`, caught: [TOKEN] });
    expect(read(`${TOKEN}\x1b]0;C:\\tools`, "win32")).toEqual({ shown: `${MASKED_SECRET}\x1b]0;C:\\tools`, caught: [TOKEN] });
  });

  test("is caught and masked in a title, also at every cut", () => {
    for (const platform of ["win32", "linux", "darwin"] as const) {
      for (const titled of [`\x1b]0;${TOKEN}\x07Bye.`, `\x1b]2;Token ${TOKEN}\x1b\\Bye.`, `\x1b]0;${TOKEN}`]) {
        for (let cut = 0; cut <= titled.length; cut++) expect(read(titled, platform, cut)).toEqual({ shown: titled.replace(TOKEN, MASKED_SECRET), caught: [TOKEN] });
      }
    }
  });

  test("a sequence cut short with no token loses nothing: the next output shows it whole", () => {
    for (const [cutShort, rest] of [["\x1b", "[2J"], ["\x1b]0;C:\\tools", "\\claude.exe\x07"], ["\x1b[?10", "49h"]] as const) {
      const { caught, secret } = signIn("win32");
      const first = secret.masked(`Hello${cutShort}`, true);
      const second = secret.masked(`${first.held}${rest}Bye.`, true);
      expect([first.shown + second.shown, second.held, caught]).toEqual([`Hello${cutShort}${rest}Bye.`, "", []]);
      expect(read(`Hello${cutShort}`, "win32")).toEqual({ shown: `Hello${cutShort}`, caught: [] });
    }
  });

  test("is caught and masked however long it and what comes inside it are", () => {
    const long = `${TOKEN}${"y".repeat(1_000_000)}`;
    const between = MODES_ENDED.repeat(50_000);
    expect(read(`${long}${between}z!`, "win32")).toEqual({ shown: `${MASKED_SECRET}${between}!`, caught: [`${long}z`] });
  });

  test("ends where the cursor moves, so what is written elsewhere is no part of it", () => {
    for (const moved of ["\x1b[5;1H", "\x1b[2C", "\x1b[?1049l", "\r\n"]) {
      expect(read(`${TOKEN}${moved}Store it safely.`, "win32")).toEqual({ shown: `${MASKED_SECRET}${moved}Store it safely.`, caught: [TOKEN] });
    }
  });

  test("ends at any sequence off Windows, where it is caught at once", () => {
    for (const platform of ["linux", "darwin"] as const) {
      const { caught, secret } = signIn(platform);
      expect(secret.masked(`Token: ${TOKEN}\x1b[?25h`, true)).toEqual({ shown: `Token: ${MASKED_SECRET}\x1b[?25h`, held: "" });
      expect(caught).toEqual([TOKEN]);
      expect(secret.masked("Hello\x1b", true)).toEqual({ shown: "Hello\x1b", held: "" });
    }
  });
});

describe("a turn the sandbox refused for want of a sandbox sign-in", () => {
  test("is one where a Claude subscription can't sign in there", () => {
    expect(wantsSandboxSignIn(refused(signsInElsewhere("subscription")))).toBe(true);
    expect(wantsSandboxSignIn(refused(signsInElsewhere("subscription"), "workspace-sandbox-not-ready"))).toBe(true);
    expect(wantsSandboxSignIn(refused(signsInElsewhere("bedrock")))).toBe(false);
    expect(wantsSandboxSignIn({ code: "sandbox-not-ready", why: { kind: "could-not-start", cause: "no VM" } })).toBe(false);
    expect(wantsSandboxSignIn(undefined)).toBe(false);
  });

  test("leaves its message to go again once signed in, while it is still the latest turn", () => {
    const message: ConversationEvent = { type: "user-message", text: "hi", authorId: "owner" };
    const refusal = refusedTurn(refused(signsInElsewhere("subscription")));
    expect(messageLeftForSandboxSignIn(stored([message, refusal, { type: "sandbox-sign-in-ended", signedIn: true }]))).toEqual(message);
    expect(messageLeftForSandboxSignIn(stored([message, refusal, { type: "user-message", text: "never mind" }]))).toBeNull();
    expect(messageLeftForSandboxSignIn(stored([message, refusal, { type: "context-cleared" }]))).toBeNull();
    expect(messageLeftForSandboxSignIn(stored([message, refusedTurn(refused(signsInElsewhere("bedrock")))]))).toBeNull();
    expect(messageLeftForSandboxSignIn(stored([message, { ...refusal, continuable: true } as ConversationEvent]))).toBeNull();
  });

  test("offers the sign-in on its error until one succeeds, and each sign-in says how it ended", () => {
    const refusal = refusedTurn(refused(signsInElsewhere("subscription")));
    const errorsOf = (events: ConversationEvent[]) =>
      buildTimeline(stored(events)).flatMap((block) => (block.kind === "error" ? [{ wants: block.wantsSandboxSignIn, since: block.sandboxSignedInSince }] : []));
    const noticesOf = (events: ConversationEvent[]) => buildTimeline(stored(events)).flatMap((block) => (block.kind === "notice" ? [block.about.kind] : []));
    const unfinished: ConversationEvent = { type: "sandbox-sign-in-ended", signedIn: false };
    const signedIn: ConversationEvent = { type: "sandbox-sign-in-ended", signedIn: true };
    expect(errorsOf([{ type: "user-message", text: "hi" }, refusal, unfinished])).toEqual([{ wants: true, since: undefined }]);
    expect(errorsOf([{ type: "user-message", text: "hi" }, refusal, unfinished, signedIn])).toEqual([{ wants: true, since: true }]);
    expect(noticesOf([refusal, unfinished, signedIn])).toEqual(["sandbox-sign-in-unfinished", "sandbox-signed-in"]);
    expect(errorsOf([refusedTurn(refused(signsInElsewhere("bedrock")))])).toEqual([{ wants: undefined, since: undefined }]);
  });

  test("a revoked sandbox token's authRequired error also retires once signed in for the sandbox", () => {
    const authError: ConversationEvent = { type: "error", message: "Please sign in again.", authRequired: true, endsTurn: true };
    const signedIn: ConversationEvent = { type: "sandbox-sign-in-ended", signedIn: true };
    const errorsOf = (events: ConversationEvent[]) =>
      buildTimeline(stored(events)).flatMap((block) => (block.kind === "error" ? [{ auth: block.authRequired, since: block.sandboxSignedInSince }] : []));
    expect(errorsOf([{ type: "user-message", text: "hi" }, authError])).toEqual([{ auth: true, since: undefined }]);
    expect(errorsOf([{ type: "user-message", text: "hi" }, authError, { type: "sandbox-sign-in-ended", signedIn: false }])).toEqual([{ auth: true, since: undefined }]);
    expect(errorsOf([{ type: "user-message", text: "hi" }, authError, signedIn])).toEqual([{ auth: true, since: true }]);
  });
});

describe("a profile's sandbox sign-in, as the store keeps it", () => {
  test("the profile only says it has one, and saving the profile again keeps it until it is taken away", () => {
    const store = new Store(":memory:");
    store.saveProfile(claude);
    expect(store.sandboxSignInOf("p1")).toBeNull();
    store.setSandboxSignIn("p1", TOKEN);
    expect(store.sandboxSignInOf("p1")).toBe(TOKEN);
    expect(store.findProfile("p1")).toEqual({ ...claude, sandboxSignedIn: true });
    expect(JSON.stringify(store.findProfile("p1"))).not.toContain(TOKEN);
    store.saveProfile({ ...claude, name: "Personal" });
    expect(store.sandboxSignInOf("p1")).toBe(TOKEN);
    store.setSandboxSignIn("p1", null);
    expect(store.findProfile("p1")).toEqual({ ...claude, name: "Personal" });
  });

  test("keeping or removing a sandbox sign-in restarts only sandboxed processes and notifies clients", () => {
    const store = new Store(":memory:");
    store.saveProfile(claude);
    const restarted: Array<{ profileId: string; options: { sandboxOnly?: boolean } | undefined }> = [];
    const broadcasts: Array<boolean | undefined> = [];
    let changed = 0;
    const hub = {
      sendEach: (make: (socket: { data: { role: "owner" } }) => { type: string; profile?: Profile }) => {
        const message = make({ data: { role: "owner" } });
        if (message.type === "profile.upserted") broadcasts.push(message.profile?.sandboxSignedIn);
      },
    };
    const conversations = {
      restartProfile: (profileId: string, options?: { sandboxOnly?: boolean }) => restarted.push({ profileId, options }),
    };
    const profiles = new ProfileService(store, hub as never, conversations as never, {}, () => undefined);
    profiles.whenProfilesChange(() => changed++);

    profiles.keepSandboxSignIn("p1", TOKEN);
    expect(store.sandboxSignInOf("p1")).toBe(TOKEN);
    expect(restarted).toEqual([{ profileId: "p1", options: { sandboxOnly: true } }]);
    expect(broadcasts).toEqual([true]);
    expect(changed).toBe(1);

    profiles.removeSandboxSignIn("p1");
    expect(store.sandboxSignInOf("p1")).toBeNull();
    expect(store.findProfile("p1")?.sandboxSignedIn).toBeUndefined();
    expect(restarted).toEqual([
      { profileId: "p1", options: { sandboxOnly: true } },
      { profileId: "p1", options: { sandboxOnly: true } },
    ]);
    expect(broadcasts).toEqual([true, undefined]);
    expect(changed).toBe(2);
  });
});

describe("pre-start sandbox checks and reworded subscription message", () => {
  test("workspaceSandboxCheckKey changes when sandbox sign-in or default profile changes", () => {
    const workspace = {
      id: "w1",
      name: "project",
      path: "/tmp/project",
      color: null,
      groupId: null,
      defaultLaunch: { harness: "claude" as const, profileId: "p1" },
      newConversationsIn: "folder" as const,
      worktreeSetup: "",
      sideChatAccess: "read-only" as const,
      sandbox: { ...NO_SANDBOX, on: true },
      sandboxPlugins: [],
      position: 0,
      createdAt: 0,
    };
    const before = workspaceSandboxCheckKey(workspace, [claude]);
    const afterSignIn = workspaceSandboxCheckKey(workspace, [{ ...claude, sandboxSignedIn: true }]);
    const afterRename = workspaceSandboxCheckKey(workspace, [{ ...claude, name: "Work" }]);
    const afterSandboxOff = workspaceSandboxCheckKey({ ...workspace, sandbox: NO_SANDBOX }, [claude]);
    expect(afterSignIn).not.toBe(before);
    expect(afterRename).not.toBe(before);
    expect(afterSandboxOff).not.toBe(before);
  });

  test("isSubscriptionSandboxBlocker matches only Claude subscription blockers", () => {
    expect(isSubscriptionSandboxBlocker({ kind: "agent-signs-in-elsewhere", agent: "Subscriber", how: "subscription" })).toBe(true);
    expect(isSubscriptionSandboxBlocker({ kind: "agent-signs-in-elsewhere", agent: "Bedrock", how: "bedrock" })).toBe(false);
    expect(isSubscriptionSandboxBlocker({ kind: "agent-kind-coming", agent: "Coder", harness: "codex" })).toBe(false);
    expect(isSubscriptionSandboxBlocker(null)).toBe(false);
  });

  test("a room's subscription blocker signs in the room's own Claude Code profile it names, not one brought or of another kind", () => {
    const pi: Profile = { ...claude, id: "p2", name: "Claude Personal", harness: "pi" };
    const subscription = signsInElsewhere("subscription");
    expect(roomProfileToSignIn(subscription, { agents: [{ profileId: "p2" }, { profileId: "p1" }] }, [claude, pi])).toBe("p1");
    expect(roomProfileToSignIn(subscription, { agents: [{ profileId: "p1", brought: { personId: "mia", name: "Claude Personal", harness: "claude", here: false } }] }, [claude])).toBeNull();
    expect(roomProfileToSignIn(subscription, { agents: [{ profileId: "p2" }] }, [claude, pi])).toBeNull();
    expect(roomProfileToSignIn(signsInElsewhere("bedrock"), { agents: [{ profileId: "p1" }] }, [claude])).toBeNull();
    expect(roomProfileToSignIn({ kind: "workspace-is-home" }, { agents: [{ profileId: "p1" }] }, [claude])).toBeNull();
  });

  test("sandboxAgentSignsInElsewhere.subscription points at the sandbox sign-in rather than CLAUDE_CODE_OAUTH_TOKEN in every language", () => {
    for (const bundle of [en, hu, es, zh, de]) {
      const text = bundle.problems.sandboxAgentSignsInElsewhere.subscription("Subscriber");
      expect(text).toContain("Subscriber");
      expect(text).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
      expect(text).not.toContain("setup-token");
    }
  });
});
