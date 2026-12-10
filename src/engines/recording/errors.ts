/**
 * Typed failures for the camera and the recorder.
 *
 * Browsers report getUserMedia problems as DOMException names that differ between engines
 * and versions (Chrome once used `PermissionDeniedError`, `DevicesNotFoundError`,
 * `TrackStartError`; Firefox uses `AbortError` for a busy camera). Everything is folded into
 * a small set of codes the UI can explain in plain language.
 */

export type CameraErrorCode =
  /** The user (or a policy) refused camera / microphone access. */
  | 'permission-denied'
  /** No camera (or the chosen one is gone). */
  | 'no-device'
  /** The OS or another app holds the camera, or the hardware failed to start. */
  | 'in-use'
  /** Camera APIs only exist on https:// and localhost. */
  | 'insecure-context'
  /** This browser has no camera API (or rejected the request as malformed). */
  | 'unsupported'
  /** No camera can satisfy the requested settings, even after every fallback. */
  | 'overconstrained'
  /** Not a failure: `close()` or a newer `open()` superseded this request. Nothing to show. */
  | 'aborted'
  | 'unknown';

export class CameraError extends Error {
  readonly code: CameraErrorCode;
  /** The DOMException / Error name the browser reported, for the "Details" disclosure. */
  readonly browserName: string | null;
  /** For `overconstrained`: the constraint the browser named, when it did. */
  readonly constraint: string | null;

  constructor(code: CameraErrorCode, message: string, options: { browserName?: string | null; constraint?: string | null; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CameraError';
    this.code = code;
    this.browserName = options.browserName ?? null;
    this.constraint = options.constraint ?? null;
  }
}

const NAME_TO_CODE: Record<string, CameraErrorCode> = {
  NotAllowedError: 'permission-denied',
  PermissionDeniedError: 'permission-denied',
  PermissionDismissedError: 'permission-denied',
  NotFoundError: 'no-device',
  DevicesNotFoundError: 'no-device',
  NotReadableError: 'in-use',
  TrackStartError: 'in-use',
  // Firefox: "Starting videoinput failed" when another app holds the camera.
  AbortError: 'in-use',
  OverconstrainedError: 'overconstrained',
  ConstraintNotSatisfiedError: 'overconstrained',
  NotSupportedError: 'unsupported',
  // getUserMedia throws TypeError for malformed constraints, and calling it on a missing
  // `navigator.mediaDevices` is a TypeError too.
  TypeError: 'unsupported',
};

function nameOf(error: unknown): string | null {
  if (error && typeof error === 'object' && 'name' in error && typeof (error as { name: unknown }).name === 'string') {
    return (error as { name: string }).name;
  }
  return null;
}

/**
 * Maps whatever getUserMedia rejected with to a `CameraError`.
 * `isSecureContext` disambiguates `SecurityError` (insecure page vs. blocked by permissions policy).
 */
export function mapGetUserMediaError(error: unknown, context: { isSecureContext?: boolean } = {}): CameraError {
  if (error instanceof CameraError) return error;
  const browserName = nameOf(error);
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Camera request failed.';
  const constraint =
    error && typeof error === 'object' && 'constraint' in error && typeof (error as { constraint: unknown }).constraint === 'string'
      ? (error as { constraint: string }).constraint
      : null;

  let code: CameraErrorCode;
  if (browserName === 'SecurityError') {
    // Insecure page, or an iframe / Permissions-Policy that does not allow the camera: the
    // user cannot grant it from the prompt either way, but the fix differs.
    code = context.isSecureContext === false ? 'insecure-context' : 'permission-denied';
  } else if (browserName === 'TypeError' && context.isSecureContext === false) {
    code = 'insecure-context';
  } else {
    code = (browserName && NAME_TO_CODE[browserName]) || 'unknown';
  }
  return new CameraError(code, message || code, { browserName, constraint, cause: error });
}

/* ------------------------------------------------------------------ */
/* Recorder                                                            */
/* ------------------------------------------------------------------ */

export type RecorderErrorCode =
  /** No MediaRecorder, or no container this browser can write. */
  | 'unsupported'
  /** The stream has no live video track. */
  | 'no-stream'
  /** Not enough storage left to record anything useful. */
  | 'storage-full'
  /** `start()` while already recording. */
  | 'busy'
  /** The recorder failed before producing any data. */
  | 'recorder-error'
  /** Stopped with zero bytes (e.g. stopped before the first frame). */
  | 'empty'
  /** `cancel()` was called while a `start()` / `stop()` promise was pending. */
  | 'cancelled';

export class RecorderError extends Error {
  readonly code: RecorderErrorCode;
  constructor(code: RecorderErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'RecorderError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* Saving                                                              */
/* ------------------------------------------------------------------ */

export type SaveRecordingErrorCode = 'storage-full' | 'empty' | 'aborted' | 'unknown';

export class SaveRecordingError extends Error {
  readonly code: SaveRecordingErrorCode;
  constructor(code: SaveRecordingErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SaveRecordingError';
    this.code = code;
  }
}
