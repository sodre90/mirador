import type { RasterizeReply, RasterizeRequest } from "./svg-rasterizer-worker.ts";

export const SVG_RASTERIZE_TIMEOUT_MS = 1_500;
const IDLE_WORKER_MS = 5_000;
const workerUrl = new URL("./svg-rasterizer-worker.ts", import.meta.url).href;

export type RasterizedSvg = { ok: true; png: Uint8Array } | { ok: false; reason: string };

interface QueuedJob {
  bytes: Uint8Array;
  size: number;
  timeoutMs: number;
  resolve: (result: RasterizedSvg) => void;
}

/** Maps resvg's internal error messages to short, safe refusal reasons without echoing raw SVG markup. */
function reasonForError(message: string): string {
  if (/nodes limit reached/i.test(message)) return "it expands into too many parts";
  if (/target size is zero|zero-sized/i.test(message)) return "it has no image";
  return "it could not be drawn as an SVG";
}

class SvgRasterizer {
  private worker: Worker | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly queue: QueuedJob[] = [];
  private active = false;
  private nextId = 1;

  rasterize(bytes: Uint8Array, size: number, timeoutMs: number): Promise<RasterizedSvg> {
    return new Promise((resolve) => {
      this.queue.push({ bytes, size, timeoutMs, resolve });
      this.drain();
    });
  }

  private drain() {
    if (this.active) return;
    const job = this.queue.shift();
    if (!job) {
      this.scheduleIdleShutdown();
      return;
    }
    this.clearIdleTimer();
    this.active = true;
    this.runJob(job);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(workerUrl);
    (worker as Worker & { unref?: () => void }).unref?.();
    this.worker = worker;
    return worker;
  }

  private discardWorker() {
    if (!this.worker) return;
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.worker = null;
  }

  private runJob(job: QueuedJob) {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    let settled = false;
    const finish = (result: RasterizedSvg, discard = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (discard) this.discardWorker();
      else {
        worker.onmessage = null;
        worker.onerror = null;
      }
      this.active = false;
      job.resolve(result);
      this.drain();
    };
    const timer = setTimeout(() => finish({ ok: false, reason: "it took too long to draw" }, true), job.timeoutMs);
    timer.unref?.();
    worker.onmessage = (event: MessageEvent<RasterizeReply>) => {
      const reply = event.data;
      if (reply.id !== id) return;
      finish(reply.ok ? { ok: true, png: new Uint8Array(reply.png) } : { ok: false, reason: reasonForError(reply.error) });
    };
    worker.onerror = () => finish({ ok: false, reason: "it could not be drawn as an SVG" }, true);
    worker.postMessage({ id, bytes: job.bytes, size: job.size } satisfies RasterizeRequest);
  }

  private scheduleIdleShutdown() {
    this.clearIdleTimer();
    if (!this.worker) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.active && this.queue.length === 0) this.discardWorker();
    }, IDLE_WORKER_MS);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer() {
    if (!this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

const rasterizer = new SvgRasterizer();

/** Rasterises an SVG into a PNG inside an isolated worker thread, terminating the worker if it exceeds `timeoutMs`. */
export function rasterizeSvgToPng(bytes: Uint8Array, { size, timeoutMs = SVG_RASTERIZE_TIMEOUT_MS }: { size: number; timeoutMs?: number }): Promise<RasterizedSvg> {
  return rasterizer.rasterize(bytes, size, timeoutMs);
}
