/**
 * getUserMedia constraint sets, most specific first.
 *
 * `ideal` values never make getUserMedia fail; only `exact` / `min` / `max` can raise
 * OverconstrainedError. So the first steps ask precisely (chosen device, exact facing) and
 * later steps relax until the bare `{ video: true }`, which any camera satisfies. The lower
 * resolution step exists because some mobile drivers refuse to start (NotReadableError)
 * at sizes they advertise.
 */

export type Facing = 'user' | 'environment';

export interface Resolution {
  width: number;
  height: number;
}

export interface CameraOpenOptions {
  facing: Facing;
  /** A `deviceId` from `listDevices()`. Asked for exactly; dropped if it is gone or cannot satisfy the request. */
  deviceId?: string;
  audio: boolean;
  /** Preferred size. Default 1280x720. */
  resolution?: Resolution;
  /** Preferred frame rate. Default 30. */
  frameRate?: number;
  /**
   * Ask for `facingMode: { exact }` before falling back to `ideal`. Used by `switchFacing()` so a
   * one-camera device does not silently reopen the same camera.
   */
  strictFacing?: boolean;
}

export const DEFAULT_RESOLUTION: Resolution = { width: 1280, height: 720 };
export const REDUCED_RESOLUTION: Resolution = { width: 640, height: 480 };
export const DEFAULT_FRAME_RATE = 30;

/**
 * Microphone processing is switched off: echo cancellation removes this tab's own playback
 * (the music the dancer is moving to), and noise suppression / AGC pump the beat. The raw
 * signal is what `estimateAudioOffset` needs.
 */
export const RECORDING_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export type VideoStepId = 'device' | 'facing-exact' | 'facing' | 'reduced' | 'any';

export interface VideoStep {
  id: VideoStepId;
  video: MediaTrackConstraints | true;
  /** This step names a specific device: `no-device` here means "that one is gone", not "there is none". */
  exactDevice: boolean;
}

function sizeAndRate(resolution: Resolution, frameRate: number): MediaTrackConstraints {
  return {
    width: { ideal: resolution.width },
    height: { ideal: resolution.height },
    frameRate: { ideal: frameRate },
  };
}

export function videoConstraintSteps(options: CameraOpenOptions): VideoStep[] {
  const resolution = options.resolution ?? DEFAULT_RESOLUTION;
  const frameRate = options.frameRate ?? DEFAULT_FRAME_RATE;
  const steps: VideoStep[] = [];
  if (options.deviceId) {
    steps.push({ id: 'device', video: { deviceId: { exact: options.deviceId }, ...sizeAndRate(resolution, frameRate) }, exactDevice: true });
  }
  if (options.strictFacing) {
    steps.push({ id: 'facing-exact', video: { facingMode: { exact: options.facing }, ...sizeAndRate(resolution, frameRate) }, exactDevice: false });
  }
  steps.push({ id: 'facing', video: { facingMode: { ideal: options.facing }, ...sizeAndRate(resolution, frameRate) }, exactDevice: false });
  if (resolution.width * resolution.height > REDUCED_RESOLUTION.width * REDUCED_RESOLUTION.height) {
    steps.push({
      id: 'reduced',
      video: { facingMode: { ideal: options.facing }, width: { ideal: REDUCED_RESOLUTION.width }, height: { ideal: REDUCED_RESOLUTION.height } },
      exactDevice: false,
    });
  }
  steps.push({ id: 'any', video: true, exactDevice: false });
  return steps;
}
