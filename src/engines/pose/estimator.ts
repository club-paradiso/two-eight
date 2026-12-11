/**
 * `createPoseEstimator`: one MediaPipe Pose Landmarker, preferably in a module Worker.
 *
 * Backend selection (`planBackends`), tried in order until one initialises AND passes a
 * warm-up inference:
 *   1. worker-gpu  — module Worker + OffscreenCanvas WebGL2 (GPU delegate)
 *   2. worker-cpu  — module Worker, WASM (XNNPACK) delegate
 *   3. main-gpu    — page thread, GPU delegate
 *   4. main-cpu    — page thread, WASM delegate
 * `preferWorker: false` drops 1–2, `preferGpu: false` drops the GPU variants. Worker variants are
 * skipped when Worker / OffscreenCanvas / createImageBitmap are missing; if the worker script
 * itself fails to load, worker-cpu is skipped too. Every skipped or failed attempt is recorded
 * with its reason in `stats().fallbacks`. If nothing starts, a PoseError('init-failed') lists them.
 * Note: MediaPipe's vision tasks upload frames as WebGL textures even with the CPU delegate,
 * so a context without any WebGL cannot run pose at all.
 */
import { PoseAbortError, PoseError, errorMessage, isAbortError, throwIfAborted } from './errors';
import { makeDetection } from './geometry';
import { denyTelemetryHosts, installNetworkGuard, type NetworkGuard } from './network-guard';
import type { PoseWorkerRequest, PoseWorkerResponse } from './protocol';
import {
  createLandmarker,
  resolveAssetUrls,
  type AssetUrls,
  type LandmarkerConfig,
  type LandmarkerHandle,
  type PoseRunningMode,
  type RawPose,
} from './runtime';
import { LatencyWindow } from './stats';
import { BASE_PATH } from '@/lib/base-path';
import type { PoseBackend, PoseDetection, PoseModel } from './types';

/** See `PoseEstimatorOptions.minPoseDetectionConfidence`. */
export const DEFAULT_MIN_CONFIDENCE = 0.8;

export type PoseFrame = ImageBitmap | HTMLVideoElement | HTMLCanvasElement;

export interface PoseEstimatorOptions {
  model: PoseModel;
  /** Max people per frame. Default 1. */
  numPoses?: number;
  /** Default true. */
  preferWorker?: boolean;
  /** Default true. */
  preferGpu?: boolean;
  /**
   * Try the GPU delegate even when WebGL reports a software renderer (SwiftShader, llvmpipe…).
   * Default false: measured in headless Chromium/SwiftShader, lite took 125 ms/frame on the
   * "GPU" vs 33 ms on the WASM CPU delegate.
   */
  allowSoftwareGpu?: boolean;
  /** Path prefix of the app ('' at the origin root). Default ''. */
  baseUrl?: string;
  /**
   * 'VIDEO' (default): tracking between frames + MediaPipe's landmark smoothing; needs ordered
   * frames (backward jumps are handled, see clock.ts). 'IMAGE': every frame independent
   * (person detector runs each time; no temporal smoothing, no lag).
   */
  runningMode?: PoseRunningMode;
  /**
   * Longest edge (px) of the bitmap sent to the worker; larger video frames are downscaled while
   * capturing. The model itself works at 256 px, so 384–512 loses nothing for a full-body dancer.
   * Default 512. Main-thread backends read the element directly and ignore this.
   */
  inputEdge?: number;
  /**
   * Default 0.8 (MediaPipe's own default is 0.5). Measured in Chromium: at 0.5 the lite model
   * reports a confident "person" on a large white digit on black (8/240 frames of a clip with
   * nobody in it); 0.7 removes it on the GPU delegate but not on the CPU delegate; 0.8 removes it
   * on both, while a real full-body person stays detected in 100 % of frames. Evidence is thin
   * (one synthetic false positive, one real photo): lower it if real dancers get dropped.
   */
  minPoseDetectionConfidence?: number;
  /** Default 0.8, see above. */
  minPosePresenceConfidence?: number;
  /** Default 0.5 (MediaPipe default). */
  minTrackingConfidence?: number;
  /** Per-frame time limit before PoseError('inference-timeout'). Default 15 000 ms. */
  detectTimeoutMs?: number;
  /** Aborts initialisation. */
  signal?: AbortSignal;
}

export interface BackendFailure {
  backend: PoseBackend;
  reason: string;
}

export interface PoseEstimatorStats {
  backend: PoseBackend;
  model: PoseModel;
  runningMode: PoseRunningMode;
  numPoses: number;
  /** Frames processed so far. */
  frames: number;
  /** Model time per frame (inside the worker / around the synchronous call). Use this for `refineProfileFromMeasurement`. */
  medianInferenceMs: number | null;
  p95InferenceMs: number | null;
  /** detect() call → result, including frame capture and worker messaging. */
  medianRoundTripMs: number | null;
  p95RoundTripMs: number | null;
  /** Time to load runtime + model and warm up the chosen backend, ms. */
  initMs: number;
  warmupMs: number;
  /** Backends skipped or failed before the chosen one, in order, with reasons. */
  fallbacks: BackendFailure[];
  /** Off-device requests refused by the network guard (MediaPipe usage telemetry). */
  blockedRequests: number;
}

export interface PoseEstimator {
  readonly backend: PoseBackend;
  readonly model: PoseModel;
  readonly runningMode: PoseRunningMode;
  readonly numPoses: number;
  readonly closed: boolean;
  /**
   * All people found in `frame`, in model order (use `selectMainPerson` to pick one).
   * An empty array means the model ran and found nobody. An ImageBitmap is TAKEN OVER: it is
   * transferred/closed by the estimator, do not use it afterwards.
   * Rejects with PoseError ('frame-unavailable' | 'inference-failed' | 'inference-timeout' | 'closed').
   */
  detect(frame: PoseFrame, timestampMs: number): Promise<PoseDetection[]>;
  stats(): PoseEstimatorStats;
  close(): void;
}

/* ------------------------------------------------------------------ */
/* Backend planning (pure)                                             */
/* ------------------------------------------------------------------ */

export interface BackendEnvironment {
  worker: boolean;
  offscreenCanvas: boolean;
  createImageBitmap: boolean;
  /** Unmasked WebGL renderer string when the browser exposes it, else null. */
  glRenderer?: string | null;
}

/** CPU emulations of a GPU: the GPU delegate on these is several times slower than the WASM delegate. */
const SOFTWARE_GL = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render/i;

export function isSoftwareRenderer(renderer: string | null | undefined): boolean {
  return typeof renderer === 'string' && SOFTWARE_GL.test(renderer);
}

function readGlRenderer(): string | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof renderer === 'string' ? renderer : null;
  } catch {
    return null;
  }
}

export function detectBackendEnvironment(): BackendEnvironment {
  return {
    worker: typeof Worker !== 'undefined',
    offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    createImageBitmap: typeof createImageBitmap === 'function',
    glRenderer: typeof document !== 'undefined' ? readGlRenderer() : null,
  };
}

export function planBackends(
  options: { preferWorker?: boolean; preferGpu?: boolean; allowSoftwareGpu?: boolean },
  env: BackendEnvironment,
): { attempts: PoseBackend[]; skipped: BackendFailure[] } {
  const preferWorker = options.preferWorker ?? true;
  const preferGpu = options.preferGpu ?? true;
  const softwareGl = !options.allowSoftwareGpu && isSoftwareRenderer(env.glRenderer);
  const all: PoseBackend[] = ['worker-gpu', 'worker-cpu', 'main-gpu', 'main-cpu'];
  const attempts: PoseBackend[] = [];
  const skipped: BackendFailure[] = [];
  const workerProblem = !env.worker
    ? 'Web Workers are not available'
    : !env.offscreenCanvas
      ? 'OffscreenCanvas is not available, MediaPipe cannot render in a worker'
      : !env.createImageBitmap
        ? 'createImageBitmap is not available, frames cannot be sent to a worker'
        : null;
  for (const backend of all) {
    const inWorker = backend.startsWith('worker');
    if (inWorker && !preferWorker) {
      skipped.push({ backend, reason: 'worker not requested (preferWorker: false)' });
    } else if (backend.endsWith('gpu') && !preferGpu) {
      skipped.push({ backend, reason: 'GPU not requested (preferGpu: false)' });
    } else if (backend.endsWith('gpu') && softwareGl) {
      skipped.push({ backend, reason: `WebGL is software-emulated (${env.glRenderer}); the CPU delegate is faster` });
    } else if (inWorker && workerProblem) {
      skipped.push({ backend, reason: workerProblem });
    } else {
      attempts.push(backend);
    }
  }
  return { attempts, skipped };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const HAVE_CURRENT_DATA = 2;

function frameSize(frame: PoseFrame): [number, number] {
  if (typeof HTMLVideoElement !== 'undefined' && frame instanceof HTMLVideoElement) return [frame.videoWidth, frame.videoHeight];
  return [frame.width, frame.height];
}

function assertFrameReady(frame: PoseFrame): void {
  if (typeof HTMLVideoElement !== 'undefined' && frame instanceof HTMLVideoElement) {
    if (frame.readyState < HAVE_CURRENT_DATA || frame.videoWidth === 0) {
      throw new PoseError('frame-unavailable', 'The video has no decoded frame yet.');
    }
  } else if (frame.width === 0 || frame.height === 0) {
    throw new PoseError('frame-unavailable', 'The frame is empty (0 × 0).');
  }
}

/** Target size for a frame whose longest edge must not exceed `edge`, or null when no resize is needed. */
export function fitWithin(width: number, height: number, edge: number): { width: number; height: number } | null {
  const longest = Math.max(width, height);
  if (!(edge > 0) || longest <= edge) return null;
  const scale = edge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function captureBitmap(frame: PoseFrame, edge: number): Promise<ImageBitmap> {
  assertFrameReady(frame);
  const [w, h] = frameSize(frame);
  const size = fitWithin(w, h, edge);
  const isBitmap = typeof ImageBitmap !== 'undefined' && frame instanceof ImageBitmap;
  if (isBitmap && !size) return frame;
  try {
    const bitmap = size
      ? await createImageBitmap(frame, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'medium' })
      : await createImageBitmap(frame);
    if (isBitmap) frame.close();
    return bitmap;
  } catch (error) {
    if (size) {
      // Some engines reject resize options; send the frame at full size instead.
      const bitmap = isBitmap ? frame : await createImageBitmap(frame);
      return bitmap;
    }
    throw new PoseError('frame-unavailable', 'Could not read the video frame.', [errorMessage(error)]);
  }
}

function toDetections(poses: RawPose[]): PoseDetection[] {
  return poses.map((pose) => makeDetection(pose.landmarks, pose.world));
}

async function preflight(urls: AssetUrls, signal?: AbortSignal): Promise<void> {
  const missing: string[] = [];
  await Promise.all(
    [urls.runtimeUrl, urls.modelUrl].map(async (url) => {
      try {
        const response = await fetch(url, { method: 'HEAD', signal });
        if (response.status === 404) missing.push(new URL(url).pathname);
      } catch (error) {
        if (isAbortError(error)) throw new PoseAbortError();
        // Offline with a service worker that ignores HEAD, etc.: let initialisation decide.
      }
    }),
  );
  if (missing.length > 0) {
    throw new PoseError('assets-missing', 'The on-device pose model is not installed on this server.', missing.map((p) => `${p}: 404`));
  }
}

/* ------------------------------------------------------------------ */
/* Backends                                                            */
/* ------------------------------------------------------------------ */

interface BackendImpl {
  run(frame: PoseFrame, timestampMs: number): Promise<{ poses: RawPose[]; inferenceMs: number }>;
  readonly initMs: number;
  readonly warmupMs: number;
  blocked(): number;
  close(): void;
}

type Pending = { resolve: (value: PoseWorkerResponse) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | null };

class WorkerChannel {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private dead: Error | null = null;
  readonly hello: Promise<void>;

  constructor() {
    // Written literally so Turbopack/webpack emit the worker as its own chunk.
    this.worker = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module', name: 'two-eight-pose' });
    let helloResolve: () => void = () => {};
    let helloReject: (error: Error) => void = () => {};
    this.hello = new Promise<void>((resolve, reject) => {
      helloResolve = resolve;
      helloReject = reject;
    });
    const helloTimer = setTimeout(() => helloReject(new Error('worker did not start within 30 s')), 30_000);
    this.worker.onmessage = (event: MessageEvent<PoseWorkerResponse>) => {
      const message = event.data;
      if (message.type === 'hello') {
        clearTimeout(helloTimer);
        helloResolve();
        return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve(message);
    };
    this.worker.onerror = (event: ErrorEvent) => {
      event.preventDefault?.();
      const error = new Error(`worker error: ${event.message || 'script failed to load'}`);
      clearTimeout(helloTimer);
      helloReject(error);
      this.fail(error);
    };
    this.worker.onmessageerror = () => this.fail(new Error('worker message could not be deserialised'));
  }

  request(
    message: { type: 'init'; config: LandmarkerConfig } | { type: 'detect'; frame: ImageBitmap; timestampMs: number },
    transfer: Transferable[], timeoutMs: number | null): Promise<PoseWorkerResponse> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise<PoseWorkerResponse>((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(id);
              reject(new PoseError('inference-timeout', `The pose model did not answer within ${Math.round(timeoutMs / 1000)} s.`));
            }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.worker.postMessage({ ...message, id } as PoseWorkerRequest, transfer);
      } catch (error) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  terminate(): void {
    try {
      this.worker.postMessage({ type: 'close' } satisfies PoseWorkerRequest);
    } catch {
      /* already gone */
    }
    this.worker.terminate();
    this.fail(new PoseError('closed', 'The pose estimator was closed.'));
  }

  private fail(error: Error): void {
    if (!this.dead) this.dead = error;
    for (const [id, entry] of Array.from(this.pending)) {
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
}

async function startWorkerBackend(channel: WorkerChannel, config: LandmarkerConfig, inputEdge: number, timeoutMs: number): Promise<BackendImpl> {
  await channel.hello;
  const reply = await channel.request({ type: 'init', config }, [], 120_000);
  if (reply.type === 'init-error') throw new Error(reply.message);
  if (reply.type !== 'ready') throw new Error(`unexpected worker reply ${reply.type}`);
  let blocked = 0;
  return {
    initMs: reply.initMs,
    warmupMs: reply.warmupMs,
    blocked: () => blocked,
    async run(frame, timestampMs) {
      const bitmap = await captureBitmap(frame, inputEdge);
      const result = await channel.request({ type: 'detect', frame: bitmap, timestampMs }, [bitmap], timeoutMs);
      if (result.type === 'detect-error') throw new PoseError('inference-failed', 'The pose model failed on this frame.', [result.message]);
      if (result.type !== 'result') throw new PoseError('inference-failed', `Unexpected worker reply ${result.type}`);
      blocked = result.blocked;
      return { poses: result.poses, inferenceMs: result.inferenceMs };
    },
    close: () => channel.terminate(),
  };
}

let mainGuard: NetworkGuard | null = null;

async function startMainBackend(config: LandmarkerConfig): Promise<BackendImpl> {
  if (typeof document === 'undefined') throw new Error('no document (not a page context)');
  mainGuard ??= installNetworkGuard(window, denyTelemetryHosts, location.href);
  const t0 = performance.now();
  const handle: LandmarkerHandle = await createLandmarker(config);
  const initMs = performance.now() - t0;
  const guard = mainGuard;
  return {
    initMs,
    warmupMs: handle.warmupMs,
    blocked: () => guard.blocked,
    async run(frame, timestampMs) {
      assertFrameReady(frame);
      try {
        return handle.run(frame, timestampMs);
      } catch (error) {
        throw new PoseError('inference-failed', 'The pose model failed on this frame.', [errorMessage(error)]);
      } finally {
        if (typeof ImageBitmap !== 'undefined' && frame instanceof ImageBitmap) frame.close();
      }
    },
    close: () => handle.close(),
  };
}

/* ------------------------------------------------------------------ */
/* Public factory                                                      */
/* ------------------------------------------------------------------ */

export async function createPoseEstimator(options: PoseEstimatorOptions): Promise<PoseEstimator> {
  const { signal } = options;
  throwIfAborted(signal);
  if (typeof window === 'undefined' || typeof location === 'undefined') {
    throw new PoseError('unsupported', 'Pose detection runs only in a browser page.');
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.instantiate !== 'function') {
    throw new PoseError('unsupported', 'This browser cannot run WebAssembly, which on-device pose detection needs.');
  }
  const model = options.model;
  const numPoses = Math.max(1, Math.min(5, Math.floor(options.numPoses ?? 1)));
  const runningMode = options.runningMode ?? 'VIDEO';
  const inputEdge = options.inputEdge ?? 512;
  const timeoutMs = options.detectTimeoutMs ?? 15_000;
  const urls = resolveAssetUrls(options.baseUrl ?? BASE_PATH, model, location.href);
  await preflight(urls, signal);

  const baseConfig = {
    urls,
    runningMode,
    numPoses,
    minPoseDetectionConfidence: options.minPoseDetectionConfidence ?? DEFAULT_MIN_CONFIDENCE,
    minPosePresenceConfidence: options.minPosePresenceConfidence ?? DEFAULT_MIN_CONFIDENCE,
    minTrackingConfidence: options.minTrackingConfidence ?? 0.5,
  };
  const plan = planBackends(options, detectBackendEnvironment());
  const fallbacks: BackendFailure[] = [...plan.skipped];
  let channel: WorkerChannel | null = null;
  let workerBroken: string | null = null;

  for (const backend of plan.attempts) {
    throwIfAborted(signal);
    const inWorker = backend.startsWith('worker');
    const delegate = backend.endsWith('gpu') ? 'GPU' : 'CPU';
    if (inWorker && workerBroken) {
      fallbacks.push({ backend, reason: workerBroken });
      continue;
    }
    let impl: BackendImpl;
    try {
      if (inWorker) {
        if (!channel) {
          try {
            channel = new WorkerChannel();
            await channel.hello;
          } catch (error) {
            workerBroken = `worker could not start: ${errorMessage(error)}`;
            channel?.terminate();
            channel = null;
            throw new Error(workerBroken);
          }
        }
        impl = await startWorkerBackend(channel, { ...baseConfig, delegate, moduleLoader: true }, inputEdge, timeoutMs);
      } else {
        impl = await startMainBackend({ ...baseConfig, delegate, moduleLoader: false });
      }
    } catch (error) {
      if (isAbortError(error)) throw error;
      fallbacks.push({ backend, reason: errorMessage(error) });
      continue;
    }
    if (!inWorker && channel) {
      channel.terminate();
      channel = null;
    }
    if (signal?.aborted) {
      impl.close();
      throw new PoseAbortError();
    }
    return new Estimator(impl, backend, model, runningMode, numPoses, fallbacks);
  }
  channel?.terminate();
  throw new PoseError(
    'init-failed',
    'On-device pose detection could not start on this device.',
    fallbacks.map((f) => `${f.backend}: ${f.reason}`),
  );
}

class Estimator implements PoseEstimator {
  private readonly inference = new LatencyWindow(240);
  private readonly roundTrip = new LatencyWindow(240);
  private isClosed = false;
  private frames = 0;

  constructor(
    private readonly impl: BackendImpl,
    readonly backend: PoseBackend,
    readonly model: PoseModel,
    readonly runningMode: PoseRunningMode,
    readonly numPoses: number,
    private readonly fallbacks: BackendFailure[],
  ) {}

  get closed(): boolean {
    return this.isClosed;
  }

  async detect(frame: PoseFrame, timestampMs: number): Promise<PoseDetection[]> {
    if (this.isClosed) {
      if (typeof ImageBitmap !== 'undefined' && frame instanceof ImageBitmap) frame.close();
      throw new PoseError('closed', 'The pose estimator was closed.');
    }
    const t0 = performance.now();
    const { poses, inferenceMs } = await this.impl.run(frame, timestampMs);
    this.inference.add(inferenceMs);
    this.roundTrip.add(performance.now() - t0);
    this.frames += 1;
    return toDetections(poses);
  }

  stats(): PoseEstimatorStats {
    return {
      backend: this.backend,
      model: this.model,
      runningMode: this.runningMode,
      numPoses: this.numPoses,
      frames: this.frames,
      medianInferenceMs: this.inference.median(),
      p95InferenceMs: this.inference.percentile(95),
      medianRoundTripMs: this.roundTrip.median(),
      p95RoundTripMs: this.roundTrip.percentile(95),
      initMs: this.impl.initMs,
      warmupMs: this.impl.warmupMs,
      fallbacks: [...this.fallbacks],
      blockedRequests: this.impl.blocked(),
    };
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    try {
      this.impl.close();
    } catch {
      /* already released */
    }
  }
}
