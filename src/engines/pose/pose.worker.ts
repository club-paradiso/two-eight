/**
 * Dedicated module worker running MediaPipe Pose Landmarker off the main thread.
 * Frames arrive as transferred ImageBitmaps and are closed here after inference.
 * Every cross-origin fetch from this scope is refused (see network-guard.ts).
 */
import { errorMessage } from './errors';
import { installNetworkGuard, sameOriginOnly } from './network-guard';
import type { PoseWorkerRequest, PoseWorkerResponse } from './protocol';
import { LandmarkerInitError, createLandmarker, type LandmarkerHandle } from './runtime';

interface WorkerScope {
  onmessage: ((event: MessageEvent<PoseWorkerRequest>) => void) | null;
  postMessage(message: PoseWorkerResponse, transfer?: Transferable[]): void;
  close(): void;
  location: { origin: string; href: string };
  fetch: typeof fetch;
}

const scope = self as unknown as WorkerScope;
const guard = installNetworkGuard(scope, sameOriginOnly(scope.location.origin), scope.location.href);
let handle: LandmarkerHandle | null = null;

/**
 * Bundlers differ: Turbopack (dev) bootstraps `{ type: 'module' }` workers as classic scripts,
 * webpack/production may emit real module workers. MediaPipe must load the matching WASM loader:
 * classic `importScripts` where it works, the ES-module loader otherwise. `importScripts()` with
 * no arguments is a no-op in classic workers and throws a TypeError in module workers.
 */
const classicWorker = (() => {
  try {
    (self as unknown as { importScripts: () => void }).importScripts();
    return true;
  } catch {
    return false;
  }
})();

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === 'init') {
    const t0 = performance.now();
    handle?.close();
    handle = null;
    createLandmarker({ ...message.config, moduleLoader: !classicWorker }).then(
      (created) => {
        handle = created;
        scope.postMessage({ type: 'ready', id: message.id, initMs: performance.now() - t0, warmupMs: created.warmupMs });
      },
      (error: unknown) => {
        scope.postMessage({
          type: 'init-error',
          id: message.id,
          stage: error instanceof LandmarkerInitError ? error.stage : 'unknown',
          message: errorMessage(error),
        });
      },
    );
    return;
  }
  if (message.type === 'detect') {
    const { frame } = message;
    try {
      if (!handle) throw new Error('Landmarker is not initialised');
      const { poses, inferenceMs } = handle.run(frame, message.timestampMs);
      const transfer: Transferable[] = [];
      for (const pose of poses) {
        transfer.push(pose.landmarks.buffer);
        if (pose.world) transfer.push(pose.world.buffer);
      }
      scope.postMessage(
        { type: 'result', id: message.id, poses, inferenceMs, width: frame.width, height: frame.height, blocked: guard.blocked },
        transfer,
      );
    } catch (error) {
      scope.postMessage({ type: 'detect-error', id: message.id, message: errorMessage(error) });
    } finally {
      frame.close();
    }
    return;
  }
  if (message.type === 'close') {
    try {
      handle?.close();
    } finally {
      handle = null;
      scope.close();
    }
  }
};

scope.postMessage({ type: 'hello' });
