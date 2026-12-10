import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { SERVER_OF, type EngineServer, type EngineServerState } from "../../../shared/voice-engine.ts";
import { modelName, type EngineService } from "../../../shared/voice-engine-models.ts";
import type { CustomEndpoint } from "../../../shared/voice.ts";
import { VoiceUnavailable } from "../voice.ts";
import { speakingVoice } from "./catalog.ts";
import type { VoiceEngineInstaller } from "./installer.ts";
import { HostProblemError, type HostProblem } from "../../../shared/host-problems.ts";

const HOST = "127.0.0.1";
const SERVERS: EngineServer[] = ["speech", "voiceModel", "speaking"];
const SERVER_MODULES: Record<EngineServer, string[]> = { speech: ["-m", "mlx_audio.server"], voiceModel: ["-m", "mlx_lm.server"], speaking: ["-m", "mlx_audio.server"] };
const STOPPED_STARTING = {
  speech: "engine-speech-server-stopped-starting",
  voiceModel: "engine-voice-model-server-stopped-starting",
  speaking: "engine-speaking-server-stopped-starting",
} as const satisfies Record<EngineServer, HostProblem["code"]>;
const DID_NOT_START = {
  speech: "engine-speech-server-start-timed-out",
  voiceModel: "engine-voice-model-server-start-timed-out",
  speaking: "engine-speaking-server-start-timed-out",
} as const satisfies Record<EngineServer, HostProblem["code"]>;
const LOG_NAMES: Record<EngineServer, string> = { speech: "voice-speech.log", voiceModel: "voice-model.log", speaking: "voice-speaking.log" };
const START_TIMEOUT_MS = 180_000;
const ANSWERING_POLL_MS = 250;
const STOP_GRACE_MS = 5_000;
/** A tenth of a second of silence: transcribing it makes mlx-audio load Whisper, which it otherwise does at the first real clip. */
const WARM_UP_CLIP = silentWav(1_600);

interface Running {
  /** By id: a server serves one model, and starts again for another, so that what it holds and its state stay true. */
  model: string;
  child: Subprocess;
  port: Promise<number>;
  stopSignal: AbortController;
  inFlight: number;
  lastUsedAt: number;
  idleStop: Timer | null;
}

export interface VoiceEngineServersOptions {
  installer: Pick<VoiceEngineInstaller, "python" | "modelDir" | "isInstalled" | "isSetUp" | "isDownloading">;
  voiceDir: string;
  logsDir: string;
  idleMs: () => number;
  onChange: () => void;
  startTimeoutMs?: number;
}

function silentWav(samples: number) {
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

function freePort() {
  const listener = Bun.listen({ hostname: HOST, port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

/** What a pid file keeps of a server, so that a later process given the same pid is told apart from it. */
interface LeftRunning {
  pid: number;
  port: number;
}

function leftRunning(pidFile: string): LeftRunning | null {
  try {
    const { pid, port } = JSON.parse(pidFile) as Partial<LeftRunning>;
    return Number.isInteger(pid) && pid! > 0 && Number.isInteger(port) ? { pid: pid!, port: port! } : null;
  } catch {
    return null;
  }
}

function isStillServing(server: EngineServer, { pid, port }: LeftRunning) {
  const command = ` ${Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]).stdout.toString().trim()} `;
  return command.includes(` ${SERVER_MODULES[server].join(" ")} `) && command.includes(` --port ${port} `);
}

const logTail = (path: string) => {
  try {
    return (
      readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .filter((line) => !line.includes("Warning") && line.trim() !== "")
        .at(-1) ?? ""
    );
  } catch {
    return "";
  }
};

const abortReasonOf = (signal: AbortSignal) => signal.reason ?? new DOMException("The operation was aborted.", "AbortError");

function untilReadyOrAborted(port: Promise<number>, signal?: AbortSignal): Promise<number> {
  if (!signal) return port;
  if (signal.aborted) return Promise.reject(abortReasonOf(signal));
  return new Promise<number>((resolve, reject) => {
    const onAbort = () => reject(abortReasonOf(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    port.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Runs the engine's servers: each starts when first used, stops when unused for a while, and stops with the host. */
export class VoiceEngineServers {
  private readonly running = new Map<EngineServer, Running>();
  private readonly state = Object.fromEntries(SERVERS.map((server) => [server, "stopped"])) as Record<EngineServer, EngineServerState>;

  constructor(private readonly options: VoiceEngineServersOptions) {
    this.stopLeftFromAnEarlierHost();
  }

  states() {
    return { ...this.state };
  }

  /** Lends a service's endpoint to `work`, starting its server with the model first; the server doesn't stop for being idle while work goes on. */
  async use<T>(service: EngineService, model: string, work: (endpoint: CustomEndpoint) => Promise<T>, askerGone?: AbortSignal): Promise<T> {
    if (askerGone?.aborted) throw abortReasonOf(askerGone);
    this.checkInstalled(model);
    const server = SERVER_OF[service];
    const running = await this.runningWith(server, model, askerGone);
    running.inFlight++;
    if (running.idleStop) clearTimeout(running.idleStop);
    running.idleStop = null;
    try {
      const port = await untilReadyOrAborted(running.port, askerGone);
      return await work({ url: `http://${HOST}:${port}/v1`, apiKey: "", model: this.options.installer.modelDir(model) });
    } finally {
      running.inFlight--;
      running.lastUsedAt = Date.now();
      if (running.inFlight === 0 && this.running.get(server) === running) {
        if (this.state[server] === "loading") void this.stop(server);
        else this.stopWhenIdle(server, running);
      }
    }
  }

  servedModels() {
    return [...this.running.values()].map(({ model }) => model);
  }

  /** For removing a model, after which no server reads its files any more, or for unloading one the settings no longer use. */
  async stopServing(model: string, why: HostProblem) {
    await Promise.all([...this.running].filter(([, running]) => running.model === model).map(([server]) => this.stop(server, why)));
  }

  /** Servers waiting to unload unload when the new idle time since their last use is up. */
  idleTimeChanged() {
    this.running.forEach((running, server) => {
      if (running.inFlight === 0) this.stopWhenIdle(server, running);
    });
  }

  /** A use waiting for the server to load fails with `why`, as stopping it on purpose is no failure of the server. */
  async stop(server: EngineServer, why?: HostProblem) {
    const running = this.running.get(server);
    if (!running) return;
    this.running.delete(server);
    running.stopSignal.abort(why ? new VoiceUnavailable(why) : new HostProblemError({ code: STOPPED_STARTING[server], log: "" }));
    if (running.idleStop) clearTimeout(running.idleStop);
    this.killGroup(running.child, "SIGTERM");
    const forceKill = setTimeout(() => this.killGroup(running.child, "SIGKILL"), STOP_GRACE_MS);
    await running.child.exited;
    clearTimeout(forceKill);
    await running.port.catch(() => {});
    this.forget(server, running);
  }

  async stopAll(why?: HostProblem) {
    await Promise.all(SERVERS.map((server) => this.stop(server, why)));
  }

  /** For the host's exit, which can't wait for the servers to stop. */
  killAllNow() {
    this.running.forEach(({ child }) => this.killGroup(child, "SIGKILL"));
  }

  private stopWhenIdle(server: EngineServer, running: Running) {
    if (running.idleStop) clearTimeout(running.idleStop);
    running.idleStop = setTimeout(() => void this.stop(server), Math.max(0, running.lastUsedAt + this.options.idleMs() - Date.now()));
  }

  private checkInstalled(model: string) {
    const { installer } = this.options;
    if (installer.isInstalled(model)) return;
    if (!installer.isSetUp()) throw new VoiceUnavailable({ code: "voice-not-set-up-here" });
    if (installer.isDownloading(model)) throw new VoiceUnavailable({ code: "voice-engine-model-downloading", model: modelName(model) });
    throw new VoiceUnavailable({ code: "voice-engine-model-not-on-mac", model: modelName(model) });
  }

  private async runningWith(server: EngineServer, model: string, askerGone?: AbortSignal) {
    let running = this.running.get(server);
    while (running && running.model !== model) {
      await this.stop(server, { code: "voice-engine-model-changed" });
      if (askerGone?.aborted) throw abortReasonOf(askerGone);
      running = this.running.get(server);
    }
    return running ?? this.start(server, model);
  }

  private start(server: EngineServer, model: string) {
    const port = freePort();
    const child = this.spawn(server, port, model);
    const stopSignal = new AbortController();
    const running: Running = { model, child, port: this.untilReady(server, child, port, model, stopSignal.signal), stopSignal, inFlight: 0, lastUsedAt: Date.now(), idleStop: null };
    this.running.set(server, running);
    this.setState(server, "loading");
    running.port.then(
      () => {
        if (this.running.get(server) === running) this.setState(server, "ready");
      },
      () => this.forget(server, running),
    );
    child.exited.then(() => this.forget(server, running));
    return running;
  }

  private spawn(server: EngineServer, port: number, model: string) {
    const { installer, logsDir } = this.options;
    const serverArgs = server === "voiceModel" ? [...SERVER_MODULES.voiceModel, "--model", installer.modelDir(model)] : [...SERVER_MODULES[server]];
    mkdirSync(logsDir, { recursive: true });
    const log = openSync(this.logPath(server), "w");
    const child = Bun.spawn([installer.python, ...serverArgs, "--host", HOST, "--port", String(port)], {
      env: this.environment(),
      stdin: "ignore",
      stdout: log,
      stderr: log,
      detached: true,
    });
    closeSync(log);
    mkdirSync(this.pidDir(), { recursive: true });
    writeFileSync(this.pidFile(server), JSON.stringify({ pid: child.pid, port } satisfies LeftRunning));
    return child;
  }

  /** Built from nothing, so the host's own keys and tokens stay out of the servers and their logs. */
  private environment() {
    const cache = join(this.options.voiceDir, "hf-cache");
    mkdirSync(cache, { recursive: true });
    return { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homedir(), TMPDIR: tmpdir(), HF_HUB_OFFLINE: "1", HF_HUB_CACHE: cache };
  }

  private async untilReady(server: EngineServer, child: Subprocess, port: number, model: string, signal: AbortSignal) {
    const deadline = Date.now() + (this.options.startTimeoutMs ?? START_TIMEOUT_MS);
    while (!(await this.answers(port, signal))) {
      if (signal.aborted) throw signal.reason;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new HostProblemError({ code: STOPPED_STARTING[server], log: logTail(this.logPath(server)) });
      }
      if (Date.now() > deadline) {
        this.killGroup(child, "SIGKILL");
        throw new HostProblemError({ code: DID_NOT_START[server], seconds: (this.options.startTimeoutMs ?? START_TIMEOUT_MS) / 1000 });
      }
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ANSWERING_POLL_MS);
        signal.addEventListener("abort", done, { once: true });
      });
    }
    if (signal.aborted) throw signal.reason;
    if (server === "speech") await this.warmUpRecognition(port, model, signal);
    if (server === "speaking") await this.warmUpSpeaking(port, model, signal);
    if (signal.aborted) throw signal.reason;
    return port;
  }

  private async answers(port: number, signal: AbortSignal) {
    return fetch(`http://${HOST}:${port}/v1/models`, { signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]) }).then(
      (response) => response.ok,
      () => false,
    );
  }

  private async warmUpRecognition(port: number, model: string, signal: AbortSignal) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(WARM_UP_CLIP)], { type: "audio/wav" }), "silence.wav");
    form.append("model", this.options.installer.modelDir(model));
    form.append("response_format", "json");
    await fetch(`http://${HOST}:${port}/v1/audio/transcriptions`, { method: "POST", body: form, signal }).catch(() => {});
  }

  /** A word spoken: mlx-audio loads the voice at the first request, and OmniVoice reads the clip it copies, which would otherwise hold up the first reply. */
  private async warmUpSpeaking(port: number, model: string, signal: AbortSignal) {
    const modelDir = this.options.installer.modelDir(model);
    await fetch(`http://${HOST}:${port}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelDir, input: "Ready.", ...speakingVoice(model, modelDir), response_format: "wav" }),
      signal,
    }).catch(() => {});
  }

  private forget(server: EngineServer, running: Running) {
    if (this.running.get(server) === running) this.running.delete(server);
    if (running.idleStop) clearTimeout(running.idleStop);
    if (!this.running.has(server)) {
      rmSync(this.pidFile(server), { force: true });
      this.setState(server, "stopped");
    }
  }

  private setState(server: EngineServer, state: EngineServerState) {
    if (this.state[server] === state) return;
    this.state[server] = state;
    this.options.onChange();
  }

  private killGroup(child: Subprocess, signal: NodeJS.Signals) {
    try {
      process.kill(-child.pid, signal);
    } catch {}
  }

  /** A host that crashed left its servers running; a pid file names each, and only a process still running that server on its port is stopped. */
  private stopLeftFromAnEarlierHost() {
    SERVERS.filter((server) => existsSync(this.pidFile(server))).forEach((server) => {
      const left = leftRunning(readFileSync(this.pidFile(server), "utf8"));
      if (left && isStillServing(server, left)) {
        try {
          process.kill(-left.pid, "SIGKILL");
        } catch {}
      }
      rmSync(this.pidFile(server), { force: true });
    });
  }

  private pidDir() {
    return join(this.options.voiceDir, "run");
  }

  private pidFile(server: EngineServer) {
    return join(this.pidDir(), `${server}.pid`);
  }

  private logPath(server: EngineServer) {
    return join(this.options.logsDir, LOG_NAMES[server]);
  }
}
