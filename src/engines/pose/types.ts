/**
 * Shared pose data contracts.
 *
 * The landmark topology is MediaPipe Pose Landmarker's 33-point BlazePose layout.
 * Everything downstream (normalisation, comparison, motion analysis, ghost overlay)
 * depends only on these types, never on MediaPipe itself, so the model can be swapped.
 */

export const LANDMARK_COUNT = 33;
/** x, y, z, visibility */
export const LM_STRIDE = 4;
/** x, y, z */
export const WORLD_STRIDE = 3;

export const LM = {
  NOSE: 0,
  LEFT_EYE_INNER: 1,
  LEFT_EYE: 2,
  LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4,
  RIGHT_EYE: 5,
  RIGHT_EYE_OUTER: 6,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_PINKY: 17,
  RIGHT_PINKY: 18,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_THUMB: 21,
  RIGHT_THUMB: 22,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_HEEL: 29,
  RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const;

export type LandmarkIndex = (typeof LM)[keyof typeof LM];

/** Left/right landmark pairs, used when a pose has to be mirrored (flip x AND swap sides). */
export const MIRROR_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 4],
  [2, 5],
  [3, 6],
  [7, 8],
  [9, 10],
  [11, 12],
  [13, 14],
  [15, 16],
  [17, 18],
  [19, 20],
  [21, 22],
  [23, 24],
  [25, 26],
  [27, 28],
  [29, 30],
  [31, 32],
];

/** Bones drawn by the skeleton overlay. */
export const SKELETON_EDGES: ReadonlyArray<readonly [number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
  [27, 29],
  [29, 31],
  [27, 31],
  [28, 30],
  [30, 32],
  [28, 32],
];

/**
 * One person's pose over time, stored as flat typed arrays (cheap to keep in
 * IndexedDB and to transfer to workers).
 *
 * Coordinates:
 *  - `landmarks`: x and y are normalised to the analysed frame (0..1, origin top-left,
 *    y down). They are NOT isotropic: multiply x by `aspect` to get a space where
 *    one unit is the frame height on both axes. z is the model's relative depth.
 *    visibility is 0..1.
 *  - `world`: metres, hip-centred, estimated by the model. This is a monocular
 *    estimate, not motion capture; depth in particular is unreliable.
 */
export interface PoseSequence {
  version: 1;
  /** Sample times in seconds on the source's media time axis, ascending. Length = frame count. */
  times: Float32Array;
  /** frameCount × 33 × 4. Frames without a detection are all zeros (visibility 0). */
  landmarks: Float32Array;
  /** frameCount × 33 × 3, or null when the model did not return world landmarks. */
  world: Float32Array | null;
  /** frameCount. 1 = a person was detected in this frame. */
  detected: Uint8Array;
  /** Analysed frame width / height. */
  aspect: number;
  /**
   * True when the analysed pixels were a horizontal mirror image of the real scene
   * (e.g. a selfie recording saved with the preview flip baked in).
   */
  mirrored: boolean;
  /** e.g. "pose_landmarker_lite". */
  model: string;
  /** Nominal sampling rate used when the sequence was produced. */
  sampleFps: number;
}

export interface PoseDetection {
  /** 33 × 4 */
  landmarks: Float32Array;
  /** 33 × 3 */
  world: Float32Array | null;
  /** Normalised bounding box of visible landmarks: x, y, w, h. */
  box: [number, number, number, number];
  /** Mean visibility of the 12 major joints (shoulders … ankles). */
  score: number;
}

/** Normalised box: x, y, w, h (origin top-left, 0..1 of the analysed frame). */
export type PoseBox = [number, number, number, number];

/** MediaPipe Pose Landmarker variants that are self-hosted under `/models/`. */
export type PoseModel = 'lite' | 'full';

/** Where inference runs: dedicated module Worker or the page's main thread, on the GPU (WebGL) or CPU (WASM) delegate. */
export type PoseBackend = 'worker-gpu' | 'worker-cpu' | 'main-gpu' | 'main-cpu';

/** `PoseSequence.model` value for a model variant, e.g. "pose_landmarker_lite". */
export function poseModelName(model: PoseModel): string {
  return `pose_landmarker_${model}`;
}

/** Major joints used for scoring. Face and finger points are too noisy to judge dancing with. */
export const MAJOR_JOINTS: readonly number[] = [
  LM.LEFT_SHOULDER,
  LM.RIGHT_SHOULDER,
  LM.LEFT_ELBOW,
  LM.RIGHT_ELBOW,
  LM.LEFT_WRIST,
  LM.RIGHT_WRIST,
  LM.LEFT_HIP,
  LM.RIGHT_HIP,
  LM.LEFT_KNEE,
  LM.RIGHT_KNEE,
  LM.LEFT_ANKLE,
  LM.RIGHT_ANKLE,
];

export function frameCount(seq: PoseSequence): number {
  return seq.times.length;
}

export function emptySequence(model = 'none', aspect = 16 / 9): PoseSequence {
  return {
    version: 1,
    times: new Float32Array(0),
    landmarks: new Float32Array(0),
    world: null,
    detected: new Uint8Array(0),
    aspect,
    mirrored: false,
    model,
    sampleFps: 0,
  };
}
