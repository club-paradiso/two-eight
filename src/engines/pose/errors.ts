/**
 * Typed failures of the pose engine. The UI maps `code` to plain-language copy and puts
 * `message` / `details` behind a "Details" disclosure. Nothing here ever falls back to
 * made-up landmarks: when pose estimation cannot run, callers get one of these.
 */

export type PoseErrorCode =
  /** A required platform feature is missing (no WebAssembly, no window). */
  | 'unsupported'
  /** `/mediapipe/*` or `/models/*.task` is not served (run `pnpm assets`). */
  | 'assets-missing'
  /** Every backend (worker/main × GPU/CPU) failed to start; `details` lists why, per backend. */
  | 'init-failed'
  /** The model threw while processing a frame. */
  | 'inference-failed'
  /** The backend did not answer within the time limit (hung GPU, crashed worker). */
  | 'inference-timeout'
  /** The video element has no decoded frame to read yet (readyState < HAVE_CURRENT_DATA). */
  | 'frame-unavailable'
  /** The video could not be loaded, decoded or seeked (or it is a live stream). */
  | 'video-unreadable'
  /** The estimator was closed (or its worker died) before the call finished. */
  | 'closed';

export class PoseError extends Error {
  override readonly name = 'PoseError';

  constructor(
    readonly code: PoseErrorCode,
    message: string,
    /** Technical detail lines, e.g. one per failed backend attempt. */
    readonly details: readonly string[] = [],
  ) {
    super(message);
  }
}

/** Same name as DOM aborts so `error.name === 'AbortError'` checks work everywhere. */
export class PoseAbortError extends Error {
  override readonly name = 'AbortError';

  constructor(message = 'Pose analysis was cancelled') {
    super(message);
  }
}

export function isPoseError(value: unknown, code?: PoseErrorCode): value is PoseError {
  return value instanceof PoseError && (code === undefined || value.code === code);
}

/** True for this engine's cancellations and any other error named 'AbortError' (e.g. DOMException). */
export function isAbortError(value: unknown): value is Error {
  return typeof value === 'object' && value !== null && (value as { name?: unknown }).name === 'AbortError';
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new PoseAbortError();
}

export function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message || value.name;
  if (typeof value === 'string') return value;
  if (typeof Event !== 'undefined' && value instanceof Event) return `${value.type} event`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
