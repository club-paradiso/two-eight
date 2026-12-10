/** Messages between `estimator.ts` (main thread) and `pose.worker.ts`. */
import type { LandmarkerConfig, RawPose } from './runtime';

export type PoseWorkerRequest =
  | { type: 'init'; id: number; config: LandmarkerConfig /* moduleLoader is decided inside the worker */ }
  | { type: 'detect'; id: number; frame: ImageBitmap; timestampMs: number }
  | { type: 'close' };

export type PoseWorkerResponse =
  | { type: 'hello' }
  | { type: 'ready'; id: number; initMs: number; warmupMs: number }
  | { type: 'init-error'; id: number; stage: string; message: string }
  | { type: 'result'; id: number; poses: RawPose[]; inferenceMs: number; width: number; height: number; blocked: number }
  | { type: 'detect-error'; id: number; message: string };
