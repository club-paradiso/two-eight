/**
 * MediaPipe Pose Landmarker, loaded at runtime from the app's own origin. Shared by the module
 * worker and the main-thread fallback; nothing here touches the DOM except through MediaPipe.
 *
 * Loading: `/mediapipe/vision_bundle.mjs` (copied from node_modules by `pnpm assets`) is imported
 * natively (`webpackIgnore`, honoured by Turbopack too), so the bundler never rewrites
 * MediaPipe's own dynamic imports and the JS always matches the self-hosted WASM version.
 *  - module worker: `FilesetResolver.forVisionTasks(base, true)` → MediaPipe imports the ES-module
 *    WASM loader (`importScripts` throws a TypeError in module workers, which it handles);
 *  - main thread: `forVisionTasks(base, false)` → MediaPipe adds a classic <script> loader.
 * Models are fetched from `/models/pose_landmarker_{lite,full}.task`.
 */
import type * as Vision from '@mediapipe/tasks-vision';
import { MonotonicTimestamps } from './clock';
import { errorMessage } from './errors';
import { packLandmarks, packWorld } from './geometry';
import type { PoseModel } from './types';

export type PoseDelegate = 'GPU' | 'CPU';
export type PoseRunningMode = 'VIDEO' | 'IMAGE';

export interface AssetUrls {
  runtimeUrl: string;
  wasmBaseUrl: string;
  modelUrl: string;
}

export interface LandmarkerConfig {
  urls: AssetUrls;
  delegate: PoseDelegate;
  runningMode: PoseRunningMode;
  numPoses: number;
  minPoseDetectionConfidence?: number;
  minPosePresenceConfidence?: number;
  minTrackingConfidence?: number;
  /** true inside a module worker (ES-module WASM loader), false on the main thread. */
  moduleLoader: boolean;
}

export interface RawPose {
  landmarks: Float32Array;
  world: Float32Array | null;
}

export interface LandmarkerHandle {
  readonly delegate: PoseDelegate;
  readonly warmupMs: number;
  /** Synchronous inference. `timestampMs` may go backwards; it is made monotonic here. */
  run(frame: TexImageSource, timestampMs: number): { poses: RawPose[]; inferenceMs: number };
  close(): void;
}

/** Absolute URLs of the self-hosted runtime + model. `baseUrl` is a path prefix ('' or '/sub'). */
export function resolveAssetUrls(baseUrl: string, model: PoseModel, pageUrl: string): AssetUrls {
  const prefix = baseUrl.replace(/\/+$/, '');
  const abs = (path: string) => new URL(`${prefix}${path}`, pageUrl).href;
  return {
    runtimeUrl: abs('/mediapipe/vision_bundle.mjs'),
    wasmBaseUrl: abs('/mediapipe/wasm'),
    modelUrl: abs(`/models/pose_landmarker_${model}.task`),
  };
}

export class LandmarkerInitError extends Error {
  override readonly name = 'LandmarkerInitError';

  constructor(
    readonly stage: 'runtime' | 'wasm' | 'graph' | 'warmup',
    message: string,
  ) {
    super(`${stage}: ${message}`);
  }
}

const visionCache = new Map<string, Promise<typeof Vision>>();

function loadVision(url: string): Promise<typeof Vision> {
  let promise = visionCache.get(url);
  if (!promise) {
    promise = import(/* webpackIgnore: true */ url) as Promise<typeof Vision>;
    promise.catch(() => visionCache.delete(url));
    visionCache.set(url, promise);
  }
  return promise;
}

function blankFrame(): TexImageSource {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(64, 64);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 64, 64);
    }
    return canvas;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  canvas.getContext('2d')?.fillRect(0, 0, 64, 64);
  return canvas;
}

export async function createLandmarker(config: LandmarkerConfig): Promise<LandmarkerHandle> {
  let vision: typeof Vision;
  try {
    vision = await loadVision(config.urls.runtimeUrl);
  } catch (error) {
    throw new LandmarkerInitError('runtime', errorMessage(error));
  }

  let fileset: Awaited<ReturnType<typeof Vision.FilesetResolver.forVisionTasks>>;
  try {
    fileset = await vision.FilesetResolver.forVisionTasks(config.urls.wasmBaseUrl, config.moduleLoader);
    if (config.moduleLoader) {
      // MediaPipe reads `self.ModuleFactory`, which the ES-module loader sets only when it is first
      // evaluated. Module imports are cached, so a SECOND landmarker in the same worker (e.g. the
      // CPU retry after a failed GPU attempt) would fail with "ModuleFactory not set". Re-arm it.
      const loader = (await import(/* webpackIgnore: true */ fileset.wasmLoaderPath)) as { default?: unknown };
      if (typeof loader.default === 'function') (globalThis as { ModuleFactory?: unknown }).ModuleFactory = loader.default;
    }
  } catch (error) {
    throw new LandmarkerInitError('wasm', errorMessage(error));
  }

  let landmarker: Vision.PoseLandmarker;
  try {
    landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: config.urls.modelUrl, delegate: config.delegate },
      runningMode: config.runningMode,
      numPoses: config.numPoses,
      minPoseDetectionConfidence: config.minPoseDetectionConfidence,
      minPosePresenceConfidence: config.minPosePresenceConfidence,
      minTrackingConfidence: config.minTrackingConfidence,
      outputSegmentationMasks: false,
    });
  } catch (error) {
    throw new LandmarkerInitError('graph', errorMessage(error));
  }

  const clock = new MonotonicTimestamps();
  const run = (frame: TexImageSource, timestampMs: number) => {
    const t0 = performance.now();
    const result =
      config.runningMode === 'VIDEO' ? landmarker.detectForVideo(frame, clock.map(timestampMs)) : landmarker.detect(frame);
    const inferenceMs = performance.now() - t0;
    const poses: RawPose[] = result.landmarks.map((points, i) => {
      const world = result.worldLandmarks[i];
      return { landmarks: packLandmarks(points), world: world && world.length > 0 ? packWorld(world) : null };
    });
    return { poses, inferenceMs };
  };

  // One inference on a blank frame: compiles shaders / allocates buffers now (so the first real
  // frame is not an outlier) and surfaces GPU failures that only appear at first use.
  let warmupMs = 0;
  try {
    const t0 = performance.now();
    run(blankFrame(), 0);
    warmupMs = performance.now() - t0;
  } catch (error) {
    try {
      landmarker.close();
    } catch {
      /* already broken */
    }
    throw new LandmarkerInitError('warmup', errorMessage(error));
  }

  return {
    delegate: config.delegate,
    warmupMs,
    run,
    close: () => landmarker.close(),
  };
}
