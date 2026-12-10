/** Name carried by every cancellation error thrown or rejected by this engine (same as DOM aborts). */
export const ABORT_ERROR_NAME = 'AbortError';

/**
 * Thrown by `analyzeBeats` / `computePeaks` tasks when `shouldAbort` returns true, and the
 * rejection reason of `analyzeAudioInWorker` when its `signal` aborts.
 *
 * A plain Error subclass (not DOMException) so it behaves the same in Workers, Node and old
 * browsers. Prefer `isAbortError(e)` over `instanceof`: it also recognises DOM AbortErrors.
 */
export class AudioAbortError extends Error {
  override readonly name = ABORT_ERROR_NAME;

  constructor(message = 'Audio analysis was aborted') {
    super(message);
  }
}

export function createAbortError(message?: string): AudioAbortError {
  return new AudioAbortError(message);
}

/** True for this engine's abort errors and for any other error named 'AbortError' (e.g. DOMException). */
export function isAbortError(value: unknown): value is Error {
  return typeof value === 'object' && value !== null && (value as { name?: unknown }).name === ABORT_ERROR_NAME;
}
