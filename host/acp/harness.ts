import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, closeSync, createWriteStream, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";
import { HostProblemError, type AgentGone, type PrelaunchFailure } from "../../shared/host-problems.ts";
import { quoteForWindowsBatch } from "./deepseek-program.ts";
import type { HarnessId } from "../../shared/model.ts";
import { switchedOn } from "../../shared/room-agent-setup.ts";
import { MIRADOR_VERSION } from "../../shared/version.ts";
import { asyncTaskUpdateOf } from "../async-tasks.ts";
import { commandLine, commandShell, withOutputAppendedTo } from "../command-shell.ts";
import { killProcessTree } from "../windows-processes.ts";
import { timestampedLines } from "../timestamped-lines.ts";
import { callersOfAsker } from "../call-sites.ts";

export type ConfigValue = string | boolean;

const PRELAUNCH_TIMEOUT_MS = 60_000;
const INITIALIZE_TIMEOUT_MS = 60_000;
const PRELAUNCH_OUTPUT_IN_ERRORS = 600;
const FORCE_KILL_GRACE_MS = 3000;
/** The longest a stop waits for an agent to be ended where it runs before its process is killed regardless. */
const END_INSIDE_WITHIN_MS = 5000;
/** A connection closes just before its process exits; a stop that has to end the agent where it runs and SIGKILL it takes the grace period and that. */
const EXIT_WAIT_MS = FORCE_KILL_GRACE_MS + END_INSIDE_WITHIN_MS + 2000;
/**
 * The connection does not wait any longer for the end of an exited agent's output: a child it started can hold the
 * output open, and Bun on Windows sometimes never reports its end, which would leave the turn running for good.
 */
const LAST_OUTPUT_AFTER_EXIT_MS = 1000;
/** Enough frames to get past `killAgent` and the callback it ran in to the code path that decided the stop. */
const STOP_CALLERS_SHOWN = 6;
/** claude-agent-acp's extension for adding a message to the running turn, advertised in `_meta.steering` at initialize. */
const STEERING_METHOD = "_session/steering";
/** claude-agent-acp's extension for stopping one of Claude Code's background tasks, answering `stopped: false` when it has none by that id. */
const ASYNC_TASK_STOP_METHOD = "_session/async_task/stop";
/**
 * The background task's session update as this client's own method. The SDK parses every `session/update` against
 * its schema's union of known updates before handlers see it, and its router throws on one whose tag is unknown, so
 * a background task's update never reaches a handler registered on `session/update`; those ride on this method.
 */
const ASYNC_TASK_UPDATE_METHOD = "_session/async_task/update";
/**
 * Mirador's extension to claude-agent-acp (patched in): after one of the tools named in this capability returns, the
 * agent asks for a note about its result for Claude Code's auto mode classifier, which reads it as the host's word.
 */
const CLASSIFIER_NOTES_CAPABILITY = "mirador/classifierNotes";
const CLASSIFIER_NOTE_METHOD = "_mirador/classifier_note";

/** opencode 2.4+ sends child-session status and updates on this notification once the client asks for `opencode/child-session-updates`. */
const OPENCODE_CHILD_UPDATE_METHOD = "opencode/session/child_update";

interface OpencodeChildUpdate {
  rootSessionId?: unknown;
  childSessionId?: unknown;
  parentSessionId?: unknown;
  depth?: unknown;
  title?: unknown;
  type?: unknown;
  update?: unknown;
}

function forwardOpencodeChildUpdate(params: OpencodeChildUpdate, listener: HarnessListener) {
  if (typeof params.rootSessionId !== "string") return;
  if (typeof params.childSessionId === "string") listener.onSubagentSession?.(params.rootSessionId, params.childSessionId);
  if (params.type !== "update" || typeof params.update !== "object" || params.update === null) return;
  const update = params.update as acp.SessionUpdate;
  const withChildMeta =
    typeof params.childSessionId === "string" && !update._meta?.["opencode/child-session"]
      ? {
          ...update,
          _meta: {
            ...update._meta,
            "opencode/child-session": {
              id: params.childSessionId,
              ...(typeof params.parentSessionId === "string" && { parentID: params.parentSessionId }),
              ...(typeof params.depth === "number" && { depth: params.depth }),
              ...(typeof params.title === "string" && { title: params.title }),
            },
          },
        }
      : update;
  listener.onSessionUpdate({ sessionId: params.rootSessionId, update: withChildMeta });
}

const sessionUpdateOf = (message: acp.AnyMessage): unknown =>
  "method" in message && message.method === acp.methods.client.session.update
    ? (message.params as { update?: unknown }).update
    : undefined;

/** The agent's background task updates on their own method, every other message as it came. */
function routeAsyncTaskUpdates(stream: acp.Stream): acp.Stream {
  return {
    writable: stream.writable,
    readable: stream.readable.pipeThrough(
      new TransformStream<acp.AnyMessage, acp.AnyMessage>({
        transform(message, controller) {
          const update = sessionUpdateOf(message);
          const carried = typeof update === "object" && update !== null ? asyncTaskUpdateOf(update) : null;
          controller.enqueue(carried ? ({ ...message, method: ASYNC_TASK_UPDATE_METHOD } as acp.AnyMessage) : message);
        },
      }),
    ),
  };
}

const latestStartByHarness = new Map<HarnessId, Promise<unknown>>();

/** One pre-launch command writing into an agent log, which another start of the same profile may write into meanwhile. */
interface PrelaunchWriting {
  besideAnother: boolean;
}

const prelaunchesWritingInto = new Map<string, Set<PrelaunchWriting>>();

function startWritingInto(logPath: string) {
  const writing: PrelaunchWriting = { besideAnother: false };
  const others = prelaunchesWritingInto.get(logPath) ?? new Set<PrelaunchWriting>();
  others.forEach((other) => (other.besideAnother = writing.besideAnother = true));
  prelaunchesWritingInto.set(logPath, others.add(writing));
  const stop = () => {
    others.delete(writing);
    if (others.size === 0 && prelaunchesWritingInto.get(logPath) === others) prelaunchesWritingInto.delete(logPath);
  };
  return { writing, stop };
}

/** Windows runs a .cmd or .bat, such as the opencode.cmd npm installs, only through cmd.exe, and refuses to spawn it otherwise. */
const isWindowsBatchFile = (program: string) => process.platform === "win32" && /\.(cmd|bat)$/i.test(program);

const isRunning = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** An agent still running once the grace is up is ended where it runs first, for as long as that may take, then its process is killed. */
async function killedAfterGrace(child: ChildProcess, endInside: (() => Promise<void>) | undefined) {
  if (!isRunning(child)) return;
  if (endInside) await Promise.race([endInside().catch(() => {}), Bun.sleep(END_INSIDE_WITHIN_MS)]);
  if (isRunning(child)) child.kill("SIGKILL");
}

/** Quotes the program path and any arguments holding spaces or cmd metacharacters (e.g. --patch, --gemini-dir, --allow-tool) for cmd.exe. */
const spawnAgent = (program: string, args: string[], environment: Record<string, string>, cwd?: string): ChildProcess =>
  isWindowsBatchFile(program)
    ? spawn(`"${program}"`, args.map(quoteForWindowsBatch), { stdio: ["pipe", "pipe", "pipe"], env: environment, ...(cwd && { cwd }), shell: true })
    : spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], env: environment, ...(cwd && { cwd }) });

/**
 * codex-acp sends an AIR client a command's output only to one that takes Zed's `terminal_output` chunks, which pi-acp
 * sends anyway. opencode knows the key too, so the others are left as they were.
 */
const commandOutputCapability = (harness: HarnessId) => (harness === "codex" ? { terminal_output: true } : {});

/** opencode 2.4+ sends child-session updates only to a client that opts in here. */
const opencodeChildSessionCapability = (harness: HarnessId) => (harness === "opencode" ? { "opencode/child-session-updates": true } : {});

/** Codex asks its questions as forms, which Mirador shows as canvas questions. Claude Code reads the capability too, so it alone hears of it. */
const formQuestionsCapability = (harness: HarnessId): Pick<acp.ClientCapabilities, "elicitation"> => (harness === "codex" ? { elicitation: { form: {} } } : {});

const classifierNotesCapability = (tools: string[] | undefined) => (tools && tools.length > 0 ? { [CLASSIFIER_NOTES_CAPABILITY]: { tools } } : {});

export interface ClassifierNoteRequest {
  sessionId: string;
  toolUseId: string;
}

const classifierNoteRequestOf = (params: unknown): ClassifierNoteRequest => {
  const { sessionId, toolUseId } = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  return { sessionId: typeof sessionId === "string" ? sessionId : "", toolUseId: typeof toolUseId === "string" ? toolUseId : "" };
};

export interface HarnessSpec {
  id: HarnessId;
  /** Names the agent process in messages, e.g. "Claude Code (work)". */
  label: string;
  logName: string;
  command: string[];
  environment: Record<string, string>;
  /** Working directory the agent process spawns in when it needs one (e.g. Antigravity adds its process cwd to Active Workspaces). */
  cwd?: string;
  /** The environment with what the profile's commands print now, read as the agent starts; unset for a profile with none. */
  readEnvironment?: (signal: AbortSignal) => Promise<Record<string, string>>;
  /** Shell command run before the agent starts, e.g. to bring up a local proxy. */
  prelaunch: string;
  /** Throws, as the agent starts, the problem that keeps its program from working, such as a Claude Code too old for its Agent SDK. */
  checkProgram?: (environment: Record<string, string>) => Promise<void>;
  /**
   * Two opencode processes starting at the same moment fail with "database is locked", and of Codex app-servers starting
   * together on a CODEX_HOME none has set up yet, all but one fail to set up its SQLite state. Their pre-launch commands
   * need not wait.
   */
  startsOneAtATime: boolean;
  /**
   * Where the agent starts is only known as it starts, as for a room's agent, which starts in its room's sandbox while
   * the room has one: in place of `command` and the environment, which it is told. A launch that throws is a start that
   * failed.
   */
  launching?: (environment: Record<string, string>) => Promise<AgentLaunch>;
  /** The tools after whose results the agent asks for a note for its auto mode classifier, by their full names. */
  classifierNotedTools?: string[];
}

/** What starts an agent process, what is told once that process has gone, or never started after all, and why it went where whatever it ran in was ended. */
export interface AgentLaunch {
  command: string[];
  environment: Record<string, string>;
  cwd?: string;
  gone?: () => void;
  goneAs?: () => AgentGone | undefined;
  /**
   * Ends the agent, with all it started, where it runs out of reach of its process's signals, as in a sandbox's VM; its
   * process then ends by itself. A launch with it stops by the end of its input alone, and is ended so after the grace.
   */
  endInside?: () => Promise<void>;
}

export interface HarnessListener {
  onSessionUpdate(notification: acp.SessionNotification): void;
  onSubagentSession?(rootSessionId: string, childSessionId: string): void;
  onPermissionRequest(request: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  onElicitationRequest(request: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse>;
  /** The note for the auto mode classifier about a tool call's result, or null for none. */
  onClassifierNoteRequest?(request: ClassifierNoteRequest): string | null;
  onExit(harness: HarnessProcess, gone: AgentGone): void;
}

/**
 * Claude Code moves the subagents its agent waits on to the background when a message joins the turn. With its
 * background tasks off it has nowhere to move them, and stops them instead.
 */
export const stopsSubagentsWhenSteered = (harness: HarnessId, environment: Record<string, string>) =>
  harness === "claude" && switchedOn(environment.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS);

export class HarnessProcess {
  private child?: ChildProcess;
  private endInside?: () => Promise<void>;
  /** Settles with why the agent process went away, e.g. it exited with 1. */
  private exited: Promise<AgentGone> = Promise.resolve({ kind: "not-running" });
  private connection?: acp.ClientConnection;
  private initialized?: Promise<acp.InitializeResponse>;
  private stopReason?: AgentGone;
  /** Counts the starts, so the process of an earlier one that goes away late leaves a later one be. */
  private startsSoFar = 0;
  private prelaunchProcess?: ChildProcess;
  private readingEnvironment?: AbortController;
  private environment: Record<string, string> = {};

  constructor(
    readonly spec: HarnessSpec,
    private readonly listener: HarnessListener,
    private readonly logDir: string,
    private readonly initializeTimeoutMs = INITIALIZE_TIMEOUT_MS,
  ) {}

  start(): Promise<acp.InitializeResponse> {
    if (!this.initialized) {
      this.stopReason = undefined;
      this.startsSoFar += 1;
      this.initialized = this.launchInTurn().catch((error) => {
        this.initialized = undefined;
        throw error;
      });
    }
    return this.initialized;
  }

  async newSession(request: acp.NewSessionRequest) {
    return this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.new, request));
  }

  async resumeSession(request: acp.ResumeSessionRequest) {
    return this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.resume, request));
  }

  async loadSession(request: acp.LoadSessionRequest) {
    return this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.load, request));
  }

  async forkSession(request: acp.ForkSessionRequest) {
    return this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.fork, request));
  }

  /** Lets go of a session so another agent process can take it over; a process that is not running holds none. */
  async closeSession(sessionId: string) {
    const capabilities = await this.initialized;
    if (!capabilities?.agentCapabilities?.sessionCapabilities?.close) return;
    await this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.close, { sessionId }));
  }

  /** What lets a session be let go of and picked up again later: closing it, and resuming or loading it. */
  async reopening() {
    const capabilities = (await this.initialized)?.agentCapabilities;
    return { close: Boolean(capabilities?.sessionCapabilities?.close), resume: Boolean(capabilities?.sessionCapabilities?.resume), load: Boolean(capabilities?.loadSession) };
  }

  /** Whether the agent's sessions take folders of their own beside the one they work in, as `additionalDirectories`. */
  async takesAdditionalDirectories() {
    return Boolean((await this.initialized)?.agentCapabilities?.sessionCapabilities?.additionalDirectories);
  }

  async listSessions(cwd?: string, cursor?: string) {
    return this.agent().request(acp.methods.agent.session.list, {
      ...(cwd !== undefined && { cwd }),
      ...(cursor !== undefined && { cursor }),
    });
  }

  async prompt(sessionId: string, prompt: acp.ContentBlock[]) {
    return this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.prompt, { sessionId, prompt }));
  }

  /**
   * Adds the message to the turn running in the session rather than starting a turn after it, and returns the agent's
   * outcome. Any other than "injected", such as "promptRequired" once the turn has ended, leaves the message the
   * caller's to send.
   */
  async steer(sessionId: string, prompt: acp.ContentBlock[]): Promise<string> {
    if (!(await this.canSteer())) return "unsupported";
    const { outcome } = await this.agent().request<{ outcome: string }>(STEERING_METHOD, {
      sessionId,
      prompt,
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    return outcome;
  }

  stopsSubagentsWhenSteered() {
    return stopsSubagentsWhenSteered(this.spec.id, this.environment);
  }

  async canSteer() {
    // opencode 2.4 advertises _session/steering, but can answer "injected" and record the message as a turn ends without answering it or reporting it unread.
    if (this.spec.id === "opencode") return false;
    const capabilities = await this.initialized;
    return (capabilities?._meta?.steering as { supported?: unknown } | undefined)?.supported === true;
  }

  /**
   * Stops one of Claude Code's background tasks, leaving the turn that started it running. False when the agent has no
   * task by that id it can stop, e.g. one that ended already.
   */
  async stopAsyncTask(sessionId: string, asyncTaskId: string): Promise<boolean> {
    const { stopped } = await this.failingWithExitReason((agent) =>
      agent.request<{ stopped: unknown }>(ASYNC_TASK_STOP_METHOD, { sessionId, asyncTaskId }),
    );
    return stopped === true;
  }

  async cancel(sessionId: string) {
    await this.agent().notify(acp.methods.agent.session.cancel, { sessionId });
  }

  async setConfigOption(sessionId: string, configId: string, value: ConfigValue) {
    const request: acp.SetSessionConfigOptionRequest =
      typeof value === "boolean" ? { sessionId, configId, type: "boolean", value } : { sessionId, configId, value };
    return this.failingWithExitReason((agent) => agent.request(acp.methods.agent.session.setConfigOption, request));
  }

  /**
   * Settles once the agent process has exited. An agent that handles the stop signal can defer it as long as it
   * likes — claude-agent-acp disposes itself on SIGTERM, which wedges when the turn is wedged — so the grace
   * period ends with SIGKILL; a connection left closed and uncleaned would fail every later prompt of its own kind.
   * Windows has no stop signal, so there the agent cannot end what it started: it is killed at once with all of it.
   * Either way the agent process went away because it was stopped, not with the exit code or signal that ended it.
   * An agent its process runs out of reach, in a sandbox's VM, gets no signal: the runtime's `exec` there passes on
   * neither, and may end of SIGTERM while the agent goes on, so its process lasts as long as the agent and the end of its
   * input alone asks it to stop; once the grace is up, it is ended where it runs before its process is killed.
   * A pre-launch command still running ends the way its timeout ends it, the shell alone, so a proxy it started in the
   * background stays up for the next start.
   */
  async stop(reason: AgentGone): Promise<AgentGone> {
    console.log(`stopping the ${this.spec.label} agent process (${this.spec.logName}, ${this.startState()}): ${reason.kind}, from ${callersOfAsker(STOP_CALLERS_SHOWN)}`);
    this.stopReason = reason;
    this.prelaunchProcess?.kill();
    this.readingEnvironment?.abort();
    const { child, endInside } = this;
    this.connection?.close();
    if (process.platform === "win32" && child?.pid !== undefined) void killProcessTree(child.pid);
    else if (child) {
      if (endInside) child.stdin?.end();
      else child.kill();
      setTimeout(() => void killedAfterGrace(child, endInside), FORCE_KILL_GRACE_MS).unref();
    }
    // A start still waiting its turn or running the pre-launch command has no process to wait for; settles once its
    // launch has ended and let go of `initialized`, so the next start begins afresh rather than join this one.
    if (this.initialized && !this.child) await this.initialized.catch(() => {});
    return this.exited;
  }

  private startState() {
    if (this.child) return "its process running";
    return this.initialized ? "starting, no process yet" : "not running";
  }

  private agent() {
    if (!this.connection) throw new HostProblemError({ code: "agent-not-running", agent: this.spec.label });
    return this.connection.agent;
  }

  /**
   * A request the agent process goes away during fails with why it went away, rather than with the closed connection,
   * and only once the process has exited, so by then the process is known to be gone.
   */
  private async failingWithExitReason<T>(request: (agent: acp.ClientConnection["agent"]) => Promise<T>): Promise<T> {
    const { connection, exited } = this;
    try {
      return await request(this.agent());
    } catch (error) {
      if (!connection?.signal.aborted) throw error;
      const reason = await Promise.race([exited, Bun.sleep(EXIT_WAIT_MS).then(() => null)]);
      throw reason === null ? error : new HostProblemError({ code: "agent-gone", agent: this.spec.label, gone: reason });
    }
  }

  private async launchInTurn() {
    const ownStart = this.startsSoFar;
    await this.readEnvironment();
    this.endIfStoppedBeforeSpawning(ownStart);
    await this.runPrelaunch();
    this.endIfStoppedBeforeSpawning(ownStart);
    await this.spec.checkProgram?.(this.environment);
    if (!this.spec.startsOneAtATime) return this.launch(ownStart);
    const previous = latestStartByHarness.get(this.spec.id) ?? Promise.resolve();
    const launched = previous.catch(() => {}).then(() => this.launch(ownStart));
    latestStartByHarness.set(this.spec.id, launched);
    return launched;
  }

  private async launch(ownStart: number) {
    this.endIfStoppedBeforeSpawning(ownStart);
    const launched: AgentLaunch = this.spec.launching
      ? await this.spec.launching(this.environment)
      : { command: this.spec.command, environment: this.environment, ...(this.spec.cwd && { cwd: this.spec.cwd }) };
    try {
      this.endIfStoppedBeforeSpawning(ownStart);
    } catch (error) {
      launched.gone?.();
      throw error;
    }
    const [command, ...args] = launched.command;
    const child = this.spawnedOrGone(launched, () => spawnAgent(command!, args, launched.environment, launched.cwd));
    this.child = child;
    this.endInside = launched.endInside;
    let exitedBecause = (_reason: AgentGone) => {};
    this.exited = new Promise((resolve) => (exitedBecause = resolve));
    let gone = false;
    const goneBecause = (reason: AgentGone) => {
      if (gone) return;
      gone = true;
      launched.gone?.();
      if (this.startsSoFar === ownStart) {
        this.connection = undefined;
        this.initialized = undefined;
        this.child = undefined;
        this.endInside = undefined;
        this.stopReason = undefined;
        this.listener.onExit(this, reason);
      }
      exitedBecause(reason);
    };
    child.on("error", (error) => child.pid === undefined && goneBecause({ kind: "could-not-start", cause: error.message }));
    const log = createWriteStream(this.logPath(), { flags: "a" });
    const stamped = timestampedLines();
    log.on("error", (error) => {
      console.error(`could not write the ${this.spec.label} agent's log:`, error.message);
      child.stderr!.unpipe(stamped);
      child.stderr!.resume();
    });
    child.stderr!.pipe(stamped).pipe(log);
    const stream = routeAsyncTaskUpdates(
      acp.ndJsonStream(
        Writable.toWeb(child.stdin!),
        Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>,
      ),
    );
    const connection = acp
      .client({ name: "mirador" })
      .onNotification(acp.methods.client.session.update, (ctx) => this.listener.onSessionUpdate(ctx.params))
      .onNotification(ASYNC_TASK_UPDATE_METHOD, (params) => params as { sessionId: string; update: object }, (ctx) =>
        this.listener.onSessionUpdate({ sessionId: ctx.params.sessionId, update: ctx.params.update as acp.SessionUpdate }),
      )
      .onNotification(OPENCODE_CHILD_UPDATE_METHOD, (params) => (typeof params === "object" && params !== null ? (params as OpencodeChildUpdate) : {}), (ctx) =>
        forwardOpencodeChildUpdate(ctx.params, this.listener),
      )
      .onRequest(acp.methods.client.session.requestPermission, (ctx) =>
        this.listener.onPermissionRequest(ctx.params, ctx.signal),
      )
      .onRequest(acp.methods.client.elicitation.create, (ctx) => this.listener.onElicitationRequest(ctx.params, ctx.signal))
      .onRequest(CLASSIFIER_NOTE_METHOD, classifierNoteRequestOf, (ctx) => ({ note: this.listener.onClassifierNoteRequest?.(ctx.params) ?? null }))
      .connect(stream);
    this.connection = connection;
    child.once("exit", (code, signal) => {
      goneBecause(this.stopReason ?? launched.goneAs?.() ?? { kind: "exited", how: String(code ?? signal) });
      setTimeout(() => connection.close(), LAST_OUTPUT_AFTER_EXIT_MS).unref();
    });
    return this.initialize();
  }

  private spawnedOrGone(launched: AgentLaunch, spawn: () => ChildProcess) {
    try {
      return spawn();
    } catch (error) {
      launched.gone?.();
      throw error;
    }
  }

  /**
   * A stop that comes while the start waits its turn or runs the pre-launch command finds no agent process to end; the
   * start ends there, as it would had the process been running, rather than start one its owner has let go of.
   */
  private endIfStoppedBeforeSpawning(ownStart: number) {
    const reason = this.stopReason;
    if (!reason) return;
    this.exited = Promise.resolve(reason);
    if (this.startsSoFar === ownStart) {
      this.connection = undefined;
      this.initialized = undefined;
      this.child = undefined;
      this.stopReason = undefined;
      this.listener.onExit(this, reason);
    }
    throw new HostProblemError({ code: "agent-gone", agent: this.spec.label, gone: reason });
  }

  /** An agent that never answers would hold up every later start of its kind, when they start one at a time. */
  private async initialize() {
    const givingUp = setTimeout(
      () => void this.stop({ kind: "no-answer", seconds: this.initializeTimeoutMs / 1000 }),
      this.initializeTimeoutMs,
    );
    try {
      return await this.failingWithExitReason((agent) =>
        agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {
            session: { notices: {} },
            ...formQuestionsCapability(this.spec.id),
            // Claude Code's background tasks come as session updates only to a client that claims the AIR asyncTasks
            // capability; an agent that knows no `_meta` ignores it.
            _meta: {
              jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } },
              ...commandOutputCapability(this.spec.id),
              ...opencodeChildSessionCapability(this.spec.id),
              ...classifierNotesCapability(this.spec.classifierNotedTools),
            },
          },
          clientInfo: { name: "mirador", version: MIRADOR_VERSION },
        }),
      );
    } catch (error) {
      if (this.stopReason === undefined) void this.stop({ kind: "could-not-start", cause: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      clearTimeout(givingUp);
    }
  }

  private async readEnvironment() {
    const reading = new AbortController();
    this.readingEnvironment = reading;
    try {
      this.environment = (await this.spec.readEnvironment?.(reading.signal)) ?? this.spec.environment;
    } catch (error) {
      if (this.stopReason === undefined) throw error;
    } finally {
      this.readingEnvironment = undefined;
    }
  }

  /**
   * The command's output goes straight to the log file rather than through a pipe: a proxy it
   * starts in the background inherits the output and would otherwise hold the pipe open. Git Bash,
   * which cannot write to a handle opened for appending, opens the file itself; every other shell
   * gets a handle to it, so the command runs as written in the user's own shell, fish or csh too.
   */
  private async runPrelaunch() {
    if (!this.spec.prelaunch.trim()) return;
    const logPath = this.logPath();
    appendFileSync(logPath, "");
    const logSizeBefore = statSync(logPath).size;
    const shell = commandShell(() => process.env.SHELL || "/bin/sh", this.environment);
    const isGitBash = process.platform === "win32" && shell.kind === "posix";
    const log = isGitBash ? "ignore" : openSync(logPath, "a");
    const command = isGitBash ? withOutputAppendedTo(logPath, this.spec.prelaunch) : this.spec.prelaunch;
    const { writing, stop: stopWriting } = startWritingInto(logPath);
    const failure = await new Promise<PrelaunchFailure | null>((resolve) => {
      const [program, ...args] = commandLine(shell, command);
      const prelaunch = spawn(program!, args, {
        env: this.environment,
        stdio: ["ignore", log, log],
      });
      this.prelaunchProcess = prelaunch;
      const timeout = setTimeout(() => {
        prelaunch.kill();
        resolve({ kind: "timed-out", seconds: PRELAUNCH_TIMEOUT_MS / 1000 });
      }, PRELAUNCH_TIMEOUT_MS);
      prelaunch.once("error", (error) => {
        clearTimeout(timeout);
        resolve({ kind: "could-not-run", cause: error.message });
      });
      prelaunch.once("exit", (code, signal) => {
        clearTimeout(timeout);
        resolve(code === 0 ? null : { kind: "exited", how: String(code ?? signal) });
      });
    }).finally(stopWriting);
    this.prelaunchProcess = undefined;
    if (log !== "ignore") closeSync(log);
    const endedByStop = this.stopReason !== undefined;
    if (failure === null || endedByStop) return;
    if (writing.besideAnother) throw new HostProblemError({ code: "prelaunch-failed", agent: this.spec.label, failure, output: "", mixedIn: logPath });
    const output = readFileSync(logPath).subarray(logSizeBefore).toString().trim().slice(-PRELAUNCH_OUTPUT_IN_ERRORS);
    throw new HostProblemError({ code: "prelaunch-failed", agent: this.spec.label, failure, output, mixedIn: null });
  }

  private logPath() {
    mkdirSync(this.logDir, { recursive: true });
    return join(this.logDir, `${this.spec.logName}.log`);
  }
}
