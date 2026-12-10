import { Emitter } from '@/lib/util';
import {
  RECORDING_AUDIO_CONSTRAINTS,
  videoConstraintSteps,
  type CameraOpenOptions,
  type Facing,
  type VideoStepId,
} from './constraints';
import { CameraError, mapGetUserMediaError, type CameraErrorCode } from './errors';

/**
 * Camera + microphone access for practice recording.
 *
 * Framework-free: the browser objects come in through `CameraEnvironment`, so the fallback
 * logic runs in node tests against a fake getUserMedia.
 */

export interface MediaDevicesLike {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  enumerateDevices(): Promise<Array<Pick<MediaDeviceInfo, 'deviceId' | 'groupId' | 'kind' | 'label'>>>;
  addEventListener?(type: 'devicechange', listener: () => void): void;
  removeEventListener?(type: 'devicechange', listener: () => void): void;
}

export interface PermissionsLike {
  query(descriptor: { name: string }): Promise<{ state: string }>;
}

export interface CameraEnvironment {
  mediaDevices: MediaDevicesLike | null;
  isSecureContext: boolean;
  permissions: PermissionsLike | null;
}

export function browserCameraEnvironment(): CameraEnvironment {
  if (typeof navigator === 'undefined') return { mediaDevices: null, isSecureContext: false, permissions: null };
  const nav = navigator as Navigator & { mediaDevices?: MediaDevices; permissions?: Permissions };
  const mediaDevices = nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function' ? nav.mediaDevices : null;
  return {
    mediaDevices,
    isSecureContext: typeof window !== 'undefined' ? window.isSecureContext : true,
    permissions: nav.permissions && typeof nav.permissions.query === 'function' ? (nav.permissions as unknown as PermissionsLike) : null,
  };
}

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

export type PermissionStateResult = 'granted' | 'denied' | 'prompt' | 'unknown';

/**
 * Asks the Permissions API without prompting. Firefox rejects the `camera` name and Safari
 * may not implement `query` at all: both answer 'unknown', which callers treat as "ask".
 */
export async function queryPermission(
  name: 'camera' | 'microphone',
  env: Pick<CameraEnvironment, 'permissions'> = browserCameraEnvironment(),
): Promise<PermissionStateResult> {
  if (!env.permissions) return 'unknown';
  try {
    const status = await env.permissions.query({ name });
    return status.state === 'granted' || status.state === 'denied' || status.state === 'prompt' ? status.state : 'unknown';
  } catch {
    return 'unknown';
  }
}

/* ------------------------------------------------------------------ */
/* Acquisition with fallbacks                                          */
/* ------------------------------------------------------------------ */

const FATAL_CODES: ReadonlySet<CameraErrorCode> = new Set(['insecure-context', 'unsupported']);
/** Codes that might be the microphone's fault rather than the camera's. */
const MIC_SUSPECT_CODES: ReadonlySet<CameraErrorCode> = new Set(['permission-denied', 'no-device', 'in-use']);

export interface AcquireResult {
  stream: MediaStream;
  /** Which fallback step produced the stream. */
  step: VideoStepId;
  /** Audio was requested but the stream was opened without it, and why. */
  audioIssue: CameraErrorCode | null;
  /** Every constraint set tried, in order (diagnostics and tests). */
  attempts: MediaStreamConstraints[];
}

/**
 * Runs the constraint steps until one opens.
 *
 *  - `overconstrained` / `in-use`: next, more relaxed step.
 *  - `no-device` on the exact-device step: the chosen camera is gone, use any matching one.
 *  - With audio requested, a denied / missing / busy error is retried once without the
 *    microphone first: a camera that works should not be lost to a missing mic.
 *  - `permission-denied` (for the camera itself), `insecure-context`, `unsupported`: stop.
 */
export async function acquireStream(
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
  options: CameraOpenOptions,
  context: { isSecureContext?: boolean; onlySteps?: readonly VideoStepId[] } = {},
): Promise<AcquireResult> {
  const steps = videoConstraintSteps(options).filter((step) => !context.onlySteps || context.onlySteps.includes(step.id));
  const audio: MediaTrackConstraints | false = options.audio ? RECORDING_AUDIO_CONSTRAINTS : false;
  const attempts: MediaStreamConstraints[] = [];
  const attempt = (constraints: MediaStreamConstraints) => {
    attempts.push(constraints);
    return getUserMedia(constraints);
  };

  let last: CameraError | null = null;
  for (const step of steps) {
    let error: CameraError;
    try {
      const stream = await attempt({ video: step.video, audio });
      return { stream, step: step.id, audioIssue: null, attempts };
    } catch (raw) {
      error = mapGetUserMediaError(raw, context);
    }
    // Chromium without a prompt UI rejects a blocked microphone with NotSupportedError.
    const micSuspect = MIC_SUSPECT_CODES.has(error.code) || error.browserName === 'NotSupportedError';
    if (FATAL_CODES.has(error.code) && !(audio && micSuspect)) throw error;

    if (audio && micSuspect) {
      const audioError = error;
      try {
        const stream = await attempt({ video: step.video, audio: false });
        return { stream, step: step.id, audioIssue: audioError.code, attempts };
      } catch (raw) {
        // Fails without the microphone too: the camera itself is the problem.
        error = mapGetUserMediaError(raw, context);
        if (FATAL_CODES.has(error.code)) throw error;
      }
    }

    last = error;
    if (error.code === 'permission-denied') throw error;
    if (error.code === 'overconstrained' || error.code === 'in-use') continue;
    if (error.code === 'no-device' && step.exactDevice) continue;
    throw error;
  }
  throw last ?? new CameraError('unknown', 'No camera could be opened.');
}

/* ------------------------------------------------------------------ */
/* Session                                                             */
/* ------------------------------------------------------------------ */

export interface CameraDevice {
  deviceId: string;
  groupId: string;
  /** Empty until the user has granted access at least once (browser privacy rule). */
  label: string;
}

export interface DeviceList {
  cameras: CameraDevice[];
  microphones: CameraDevice[];
  /** False before permission: labels are blank and Safari also blanks the ids. */
  labelsAvailable: boolean;
}

export interface CameraSettings {
  /** As delivered (after any OS rotation the browser applies). null = not reported. */
  width: number | null;
  height: number | null;
  frameRate: number | null;
  /** As the browser reports it; most desktop webcams report nothing (null). */
  facing: Facing | null;
  deviceId: string | null;
  label: string;
  /** A live audio track is in the stream. */
  audio: boolean;
  /** Audio was asked for but is missing, and why ('permission-denied', 'no-device', 'in-use'). */
  audioIssue: CameraErrorCode | null;
  /** Which constraint step opened the camera ('device', 'facing', 'reduced', 'any', ...). */
  step: VideoStepId;
}

export type CameraState = 'idle' | 'opening' | 'open' | 'ended' | 'closed';

export interface CameraEvents {
  /**
   * A track ended without `close()`: camera unplugged, permission revoked, the OS gave the
   * camera to another app. When the video track ends the session state becomes 'ended'.
   */
  ended: { kind: 'video' | 'audio'; label: string };
  /** The OS paused / resumed delivery (iOS interruptions, privacy shutters). */
  muted: { kind: 'video' | 'audio'; muted: boolean };
  devicechange: DeviceList;
  state: CameraState;
}

export interface SwitchResult {
  switched: boolean;
  /** Why nothing changed: no camera on the other side and no second device. */
  reason?: 'no-other-camera';
  settings: CameraSettings;
}

function isFacing(value: unknown): value is Facing {
  return value === 'user' || value === 'environment';
}

export class CameraSession extends Emitter<CameraEvents> {
  private readonly env: CameraEnvironment;
  private current: MediaStream | null = null;
  private options: CameraOpenOptions | null = null;
  private step: VideoStepId = 'any';
  private audioIssue: CameraErrorCode | null = null;
  private generation = 0;
  private status: CameraState = 'idle';
  private detachTracks: Array<() => void> = [];
  private listeningForDevices = false;

  constructor(env: CameraEnvironment = browserCameraEnvironment()) {
    super();
    this.env = env;
  }

  get stream(): MediaStream | null {
    return this.current;
  }

  get state(): CameraState {
    return this.status;
  }

  /** The options of the last successful `open()` (with the facing actually in use). */
  get openOptions(): CameraOpenOptions | null {
    return this.options ? { ...this.options } : null;
  }

  private setState(state: CameraState): void {
    if (this.status === state) return;
    this.status = state;
    this.emit('state', state);
  }

  private requireDevices(): MediaDevicesLike {
    if (this.env.mediaDevices) return this.env.mediaDevices;
    throw this.env.isSecureContext
      ? new CameraError('unsupported', 'This browser has no camera API.')
      : new CameraError('insecure-context', 'The camera only works on a secure (https) page.');
  }

  /**
   * Opens (or re-opens) the camera. Any previous stream is stopped first: phones cannot run
   * two cameras at once. Rejects with a `CameraError`.
   */
  async open(options: CameraOpenOptions): Promise<CameraSettings> {
    const devices = this.requireDevices();
    const generation = ++this.generation;
    this.releaseStream();
    this.setState('opening');
    let result: AcquireResult;
    try {
      result = await acquireStream((c) => devices.getUserMedia(c), options, { isSecureContext: this.env.isSecureContext });
    } catch (error) {
      if (generation === this.generation) this.setState('idle');
      throw await this.explain(error);
    }
    if (generation !== this.generation) {
      for (const track of result.stream.getTracks()) track.stop();
      throw new CameraError('aborted', 'The camera request was superseded.');
    }
    this.adopt(result, options);
    return this.settings();
  }

  /**
   * Some engines report a blocked camera with a vague error (headless Chromium: NotSupportedError).
   * When the Permissions API says the camera is denied, that is the real cause.
   */
  private async explain(error: unknown): Promise<unknown> {
    if (!(error instanceof CameraError) || (error.code !== 'unsupported' && error.code !== 'unknown')) return error;
    if (!this.env.mediaDevices) return error;
    const state = await queryPermission('camera', this.env);
    if (state !== 'denied') return error;
    return new CameraError('permission-denied', error.message, { browserName: error.browserName, cause: error });
  }

  private adopt(result: AcquireResult, options: CameraOpenOptions): void {
    this.current = result.stream;
    this.step = result.step;
    this.audioIssue = result.audioIssue;
    const video = result.stream.getVideoTracks()[0];
    const reported = video?.getSettings?.().facingMode;
    this.options = { ...options, facing: isFacing(reported) ? reported : options.facing, strictFacing: undefined };
    for (const track of result.stream.getTracks()) this.watchTrack(track);
    this.listenForDevices(true);
    this.setState('open');
  }

  private watchTrack(track: MediaStreamTrack): void {
    const kind = track.kind === 'audio' ? 'audio' : 'video';
    const onEnded = () => {
      if (this.current?.getTracks().includes(track) !== true) return;
      this.emit('ended', { kind, label: track.label });
      if (kind === 'video') this.setState('ended');
    };
    const onMute = () => this.emit('muted', { kind, muted: true });
    const onUnmute = () => this.emit('muted', { kind, muted: false });
    track.addEventListener('ended', onEnded);
    track.addEventListener('mute', onMute);
    track.addEventListener('unmute', onUnmute);
    this.detachTracks.push(() => {
      track.removeEventListener('ended', onEnded);
      track.removeEventListener('mute', onMute);
      track.removeEventListener('unmute', onUnmute);
    });
  }

  private readonly onDeviceChange = () => {
    void this.listDevices().then(
      (list) => this.emit('devicechange', list),
      () => undefined,
    );
  };

  private listenForDevices(on: boolean): void {
    const devices = this.env.mediaDevices;
    if (!devices || on === this.listeningForDevices) return;
    if (on) devices.addEventListener?.('devicechange', this.onDeviceChange);
    else devices.removeEventListener?.('devicechange', this.onDeviceChange);
    this.listeningForDevices = on;
  }

  private releaseStream(): void {
    for (const detach of this.detachTracks.splice(0)) detach();
    if (this.current) for (const track of this.current.getTracks()) track.stop();
    this.current = null;
  }

  /** What the camera actually delivers. Throws if the camera is not open. */
  settings(): CameraSettings {
    const stream = this.current;
    if (!stream) throw new CameraError('unknown', 'The camera is not open.');
    const video = stream.getVideoTracks()[0];
    const s: MediaTrackSettings = video?.getSettings?.() ?? {};
    return {
      width: typeof s.width === 'number' ? s.width : null,
      height: typeof s.height === 'number' ? s.height : null,
      frameRate: typeof s.frameRate === 'number' ? s.frameRate : null,
      facing: isFacing(s.facingMode) ? s.facingMode : null,
      deviceId: typeof s.deviceId === 'string' && s.deviceId ? s.deviceId : null,
      label: video?.label ?? '',
      audio: stream.getAudioTracks().some((track) => track.readyState === 'live'),
      audioIssue: this.audioIssue,
      step: this.step,
    };
  }

  async listDevices(): Promise<DeviceList> {
    const devices = this.requireDevices();
    const all = await devices.enumerateDevices();
    const pick = (kind: MediaDeviceKind) =>
      all.filter((d) => d.kind === kind).map((d) => ({ deviceId: d.deviceId, groupId: d.groupId, label: d.label }));
    const cameras = pick('videoinput');
    const microphones = pick('audioinput');
    return { cameras, microphones, labelsAvailable: [...cameras, ...microphones].some((d) => d.label !== '') };
  }

  /**
   * Turns to the camera on the other side. On a phone that is `facingMode: exact`; where the
   * browser reports no facing (desktop) it cycles to the next camera device instead. With a
   * single camera the previous one is reopened and `switched` is false.
   */
  async switchFacing(): Promise<SwitchResult> {
    const previous = this.options;
    if (!previous || !this.current) throw new CameraError('unknown', 'The camera is not open.');
    const devices = this.requireDevices();
    const before = this.settings();
    const target: Facing = (before.facing ?? previous.facing) === 'user' ? 'environment' : 'user';
    const generation = ++this.generation;
    this.releaseStream();
    this.setState('opening');
    const gum = (c: MediaStreamConstraints) => devices.getUserMedia(c);
    const context = { isSecureContext: this.env.isSecureContext };
    const settle = (result: AcquireResult, options: CameraOpenOptions) => {
      if (generation !== this.generation) {
        for (const track of result.stream.getTracks()) track.stop();
        throw new CameraError('aborted', 'The camera request was superseded.');
      }
      this.adopt(result, options);
      return this.settings();
    };

    const facingOptions: CameraOpenOptions = { ...previous, facing: target, deviceId: undefined, strictFacing: true };
    try {
      const result = await acquireStream(gum, facingOptions, { ...context, onlySteps: ['facing-exact'] });
      return { switched: true, settings: settle(result, facingOptions) };
    } catch (error) {
      if (error instanceof CameraError && (error.code === 'aborted' || error.code === 'permission-denied' || FATAL_CODES.has(error.code))) {
        if (generation === this.generation) this.setState('idle');
        throw error;
      }
    }

    // No camera reports the other facing: try the next device in the list.
    let list: DeviceList | null = null;
    try {
      list = await this.listDevices();
    } catch {
      list = null;
    }
    const cameras = list?.cameras.filter((camera) => camera.deviceId) ?? [];
    if (cameras.length > 1) {
      const index = cameras.findIndex((camera) => camera.deviceId === before.deviceId);
      const next = cameras[(index + 1) % cameras.length];
      if (next && next.deviceId !== before.deviceId) {
        const deviceOptions: CameraOpenOptions = { ...previous, deviceId: next.deviceId };
        try {
          const result = await acquireStream(gum, deviceOptions, { ...context, onlySteps: ['device'] });
          return { switched: true, settings: settle(result, deviceOptions) };
        } catch (error) {
          if (error instanceof CameraError && error.code === 'aborted') throw error;
        }
      }
    }

    try {
      const reopenOptions: CameraOpenOptions = { ...previous, deviceId: before.deviceId ?? previous.deviceId };
      const result = await acquireStream(gum, reopenOptions, context);
      return { switched: false, reason: 'no-other-camera', settings: settle(result, reopenOptions) };
    } catch (error) {
      if (generation === this.generation) this.setState('idle');
      throw error;
    }
  }

  /** Stops every track (the camera light goes off) and forgets the stream. Safe to call twice. */
  close(): void {
    this.generation += 1;
    this.releaseStream();
    this.listenForDevices(false);
    this.setState('closed');
  }
}
