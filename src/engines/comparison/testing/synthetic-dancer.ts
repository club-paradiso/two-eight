/**
 * Test helper: a parametric 2D stick-figure dancer that produces `PoseSequence`s with exactly
 * known timing, proportions, camera framing, noise and visibility, so the comparison and motion
 * engines can be checked against ground truth. Not used by the app.
 */
import { LANDMARK_COUNT, LM, LM_STRIDE, MIRROR_PAIRS } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';

export type AngleKey =
  | 'leftShoulder'
  | 'leftElbow'
  | 'rightShoulder'
  | 'rightElbow'
  | 'leftHip'
  | 'leftKnee'
  | 'rightHip'
  | 'rightKnee';

/**
 * Joint angles in radians. Shoulder / hip: 0 = the limb hangs along the torso, positive = away
 * from the body's midline. Elbow / knee: bend relative to the segment above.
 */
export type DancerAngles = Record<AngleKey, number> & {
  /** Sideways lean of the torso. */
  lean: number;
  /** Hip-centre travel in torso lengths. */
  hipX: number;
  hipY: number;
};

export interface DancerOptions {
  durationSec: number;
  /** Default 30. */
  fps?: number;
  /** Time of the first frame. Default 0. */
  startSec?: number;
  /** Frame width / height. Default 16 / 9. */
  aspect?: number;
  /** Multiplies the body size in the picture (camera distance, body size). Default 1. */
  scale?: number;
  /** Shift of the body in the picture, in frame heights. */
  offsetX?: number;
  offsetY?: number;
  /** The dancer does everything this many seconds LATER (negative = early). */
  delaySec?: number;
  /** Mirror image of the performance: x flipped and left/right swapped. */
  mirror?: boolean;
  /**
   * Body turned by this many radians about the vertical axis. The (planar) figure is projected
   * orthographically, so every horizontal extent shrinks by cos(yaw): shoulders, hips AND limbs.
   */
  yaw?: number;
  /**
   * Vertical foreshortening of the whole figure (camera far above or below: cos of the elevation
   * angle). Default 1.
   */
  verticalScale?: number;
  /** Seen from behind: the figure's left side appears on the picture's left. Default false. */
  facingAway?: boolean;
  /** Body build multipliers (1 = default proportions). */
  build?: Partial<Record<'shoulderWidth' | 'hipWidth' | 'upperArm' | 'forearm' | 'thigh' | 'shin', number>>;
  /** Another choreography: shifts the phase of every joint's sinusoids by this many radians times a per-joint factor. */
  variant?: number;
  /** Gaussian landmark noise, standard deviation in frame heights. */
  noiseSigma?: number;
  seed?: number;
  /** Visibility per landmark; return undefined for the default 0.95. */
  visibility?: (landmark: number, timeSec: number, frame: number) => number | undefined;
  /** Return false to make a frame undetected (all zeros). */
  detected?: (frame: number, timeSec: number) => boolean;
  /** Dance time as a function of clock time. Default: identity. */
  timeWarp?: (timeSec: number) => number;
  /** Scales how far single joints swing around their mean (1 = full choreography). */
  amplitude?: Partial<Record<AngleKey, number>>;
  /** Last edit of the joint angles before the skeleton is built, e.g. to keep an elbow bent. */
  adjust?: (angles: DancerAngles, timeSec: number) => void;
}

const TWO_PI = 2 * Math.PI;
/** Torso length (shoulder centre to hip centre) in frame heights at scale 1. */
const TORSO = 0.22;
const SHOULDER_HALF_WIDTH = 0.36;
const HIP_HALF_WIDTH = 0.2;
const UPPER_ARM = 0.55;
const FOREARM = 0.5;
const THIGH = 0.85;
const SHIN = 0.8;
const DEFAULT_VISIBILITY = 0.95;

const wave = (t: number, hz: number, phase: number): number => Math.sin(TWO_PI * hz * t + phase);

/**
 * The choreography: each joint is a mean plus one or two sinusoids. Left and right differ on
 * purpose (so a mirrored performance is measurably different) and the frequencies are unrelated
 * (so the motion does not repeat within a second and a time shift is unambiguous).
 */
const CHOREOGRAPHY: Record<AngleKey, { mean: number; swing: (t: number) => number }> = {
  leftShoulder: { mean: 1.5, swing: (t) => 0.7 * wave(t, 0.5, 0.3) + 0.25 * wave(t, 1.3, 1.0) },
  leftElbow: { mean: 0.8, swing: (t) => 0.6 * wave(t, 0.75, 1.1) },
  rightShoulder: { mean: 0.5, swing: (t) => 0.4 * wave(t, 0.4, 2.0) + 0.2 * wave(t, 1.1, 0) },
  rightElbow: { mean: 0.6, swing: (t) => 0.5 * wave(t, 0.9, 0.2) },
  leftHip: { mean: 0.25, swing: (t) => 0.2 * wave(t, 0.6, 0.5) },
  leftKnee: { mean: 0.3, swing: (t) => 0.25 * wave(t, 0.8, 2.2) },
  rightHip: { mean: 0.15, swing: (t) => 0.15 * wave(t, 0.45, 1.4) },
  rightKnee: { mean: 0.25, swing: (t) => 0.2 * wave(t, 0.7, 0.9) },
};
const ANGLE_KEYS = Object.keys(CHOREOGRAPHY) as AngleKey[];

/**
 * Joint angles of the choreography at dance time `t`. `variant` ≠ 0 gives an unrelated dance with
 * the same vocabulary (the same means and swings, but every joint runs on its own shifted clock).
 */
export function danceAngles(
  t: number,
  amplitude: Partial<Record<AngleKey, number>> = {},
  variant = 0,
): DancerAngles {
  const angles = {
    lean: 0.08 * wave(t, 0.35, variant * 0.7),
    hipX: 0.15 * wave(t, 0.3, variant * 1.3),
    hipY: 0.04 * wave(t, 1.0, variant * 0.4),
  } as DancerAngles;
  ANGLE_KEYS.forEach((key, i) => {
    const { mean, swing } = CHOREOGRAPHY[key];
    // Shifting time by a joint-specific amount decorrelates the joints from the original dance.
    const shifted = t + variant * (1.7 + 0.9 * i);
    angles[key] = mean + (amplitude[key] ?? 1) * swing(shifted);
  });
  return angles;
}

/** Small deterministic PRNG (mulberry32) so noisy sequences are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number): number {
  const u = Math.max(random(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TWO_PI * random());
}

type Vec = readonly [number, number];
const add = (a: Vec, b: Vec, k = 1): Vec => [a[0] + b[0] * k, a[1] + b[1] * k];

type Build = Record<'shoulderWidth' | 'hipWidth' | 'upperArm' | 'forearm' | 'thigh' | 'shin', number>;

/** The 33 landmarks in torso lengths around the hip centre's rest position (y down), seen from the front. */
function skeleton(angles: DancerAngles, build: Build): Vec[] {
  const up: Vec = [Math.sin(angles.lean), -Math.cos(angles.lean)];
  const down: Vec = [-up[0], -up[1]];
  // Towards the picture's right, which is the LEFT side of a dancer facing the camera.
  const side: Vec = [Math.cos(angles.lean), Math.sin(angles.lean)];
  const direction = (sign: number, angle: number): Vec => [
    down[0] * Math.cos(angle) + sign * side[0] * Math.sin(angle),
    down[1] * Math.cos(angle) + sign * side[1] * Math.sin(angle),
  ];

  const points: Vec[] = Array.from({ length: LANDMARK_COUNT }, () => [0, 0] as Vec);
  const hip: Vec = [angles.hipX, angles.hipY];
  const shoulder = add(hip, up);
  const nose = add(shoulder, up, 0.42);
  points[LM.NOSE] = nose;

  const sides = [
    { sign: 1, shoulderAngle: angles.leftShoulder, elbowAngle: angles.leftElbow, hipAngle: angles.leftHip, kneeAngle: angles.leftKnee },
    { sign: -1, shoulderAngle: angles.rightShoulder, elbowAngle: angles.rightElbow, hipAngle: angles.rightHip, kneeAngle: angles.rightKnee },
  ];
  for (const s of sides) {
    const left = s.sign === 1;
    const lateral = s.sign;
    const eyeLevel = add(nose, up, 0.06);
    points[left ? LM.LEFT_EYE_INNER : LM.RIGHT_EYE_INNER] = add(eyeLevel, side, 0.03 * lateral);
    points[left ? LM.LEFT_EYE : LM.RIGHT_EYE] = add(eyeLevel, side, 0.05 * lateral);
    points[left ? LM.LEFT_EYE_OUTER : LM.RIGHT_EYE_OUTER] = add(eyeLevel, side, 0.07 * lateral);
    points[left ? LM.LEFT_EAR : LM.RIGHT_EAR] = add(add(nose, up, 0.03), side, 0.12 * lateral);
    points[left ? LM.MOUTH_LEFT : LM.MOUTH_RIGHT] = add(add(nose, up, -0.07), side, 0.04 * lateral);

    const shoulderJoint = add(shoulder, side, SHOULDER_HALF_WIDTH * build.shoulderWidth * lateral);
    const upperArm = direction(s.sign, s.shoulderAngle);
    const forearm = direction(s.sign, s.shoulderAngle + s.elbowAngle);
    const elbow = add(shoulderJoint, upperArm, UPPER_ARM * build.upperArm);
    const wrist = add(elbow, forearm, FOREARM * build.forearm);
    const across: Vec = [-forearm[1], forearm[0]];
    points[left ? LM.LEFT_SHOULDER : LM.RIGHT_SHOULDER] = shoulderJoint;
    points[left ? LM.LEFT_ELBOW : LM.RIGHT_ELBOW] = elbow;
    points[left ? LM.LEFT_WRIST : LM.RIGHT_WRIST] = wrist;
    points[left ? LM.LEFT_PINKY : LM.RIGHT_PINKY] = add(add(wrist, forearm, 0.14), across, 0.03);
    points[left ? LM.LEFT_INDEX : LM.RIGHT_INDEX] = add(wrist, forearm, 0.17);
    points[left ? LM.LEFT_THUMB : LM.RIGHT_THUMB] = add(add(wrist, forearm, 0.07), across, -0.04);

    const hipJoint = add(hip, side, HIP_HALF_WIDTH * build.hipWidth * lateral);
    const thigh = direction(s.sign, s.hipAngle);
    const shin = direction(s.sign, s.hipAngle - s.kneeAngle);
    const knee = add(hipJoint, thigh, THIGH * build.thigh);
    const ankle = add(knee, shin, SHIN * build.shin);
    points[left ? LM.LEFT_HIP : LM.RIGHT_HIP] = hipJoint;
    points[left ? LM.LEFT_KNEE : LM.RIGHT_KNEE] = knee;
    points[left ? LM.LEFT_ANKLE : LM.RIGHT_ANKLE] = ankle;
    points[left ? LM.LEFT_HEEL : LM.RIGHT_HEEL] = add(ankle, down, 0.09);
    points[left ? LM.LEFT_FOOT_INDEX : LM.RIGHT_FOOT_INDEX] = add(add(ankle, down, 0.08), side, 0.2 * lateral);
  }
  return points;
}

/** Generates the dancer's pose sequence. */
export function makeDancer(options: DancerOptions): PoseSequence {
  const fps = options.fps ?? 30;
  const startSec = options.startSec ?? 0;
  const aspect = options.aspect ?? 16 / 9;
  const bodyScale = TORSO * (options.scale ?? 1);
  const centreX = aspect / 2 + (options.offsetX ?? 0);
  const centreY = 0.55 + (options.offsetY ?? 0);
  const delaySec = options.delaySec ?? 0;
  const noiseSigma = options.noiseSigma ?? 0;
  const random = mulberry32(options.seed ?? 1);
  const warp = options.timeWarp ?? ((t: number) => t);
  const build: Build = {
    shoulderWidth: 1,
    hipWidth: 1,
    upperArm: 1,
    forearm: 1,
    thigh: 1,
    shin: 1,
    ...options.build,
  };
  // Orthographic view of the planar figure: horizontal extents shrink with yaw, vertical ones with
  // the camera's elevation; seen from behind, left and right trade places in the picture.
  const xScale = Math.cos(options.yaw ?? 0) * (options.facingAway ? -1 : 1);
  const yScale = options.verticalScale ?? 1;

  const count = Math.floor(options.durationSec * fps + 1e-6) + 1;
  const times = new Float32Array(count);
  const landmarks = new Float32Array(count * LANDMARK_COUNT * LM_STRIDE);
  const detected = new Uint8Array(count);

  for (let f = 0; f < count; f += 1) {
    const timeSec = startSec + f / fps;
    times[f] = timeSec;
    // Noise is drawn for every frame, detected or not, so dropouts do not change the noise of
    // the frames that remain.
    const noise = new Float64Array(LANDMARK_COUNT * 2);
    if (noiseSigma > 0) {
      for (let i = 0; i < noise.length; i += 1) noise[i] = gaussian(random) * noiseSigma;
    }
    if (options.detected && !options.detected(f, timeSec)) continue;
    detected[f] = 1;

    const danceTime = warp(timeSec - delaySec);
    const angles = danceAngles(danceTime, options.amplitude, options.variant ?? 0);
    options.adjust?.(angles, timeSec);
    const body = skeleton(angles, build);

    const xs = new Float64Array(LANDMARK_COUNT);
    const ys = new Float64Array(LANDMARK_COUNT);
    const visibility = new Float64Array(LANDMARK_COUNT);
    for (let j = 0; j < LANDMARK_COUNT; j += 1) {
      const p = body[j]!;
      const x = centreX + bodyScale * p[0] * xScale + noise[j * 2]!;
      xs[j] = options.mirror ? aspect - x : x;
      ys[j] = centreY + bodyScale * p[1] * yScale + noise[j * 2 + 1]!;
      visibility[j] = options.visibility?.(j, timeSec, f) ?? DEFAULT_VISIBILITY;
    }
    if (options.mirror) {
      for (const [a, b] of MIRROR_PAIRS) {
        [xs[a], xs[b]] = [xs[b]!, xs[a]!];
        [ys[a], ys[b]] = [ys[b]!, ys[a]!];
        [visibility[a], visibility[b]] = [visibility[b]!, visibility[a]!];
      }
    }
    const base = f * LANDMARK_COUNT * LM_STRIDE;
    for (let j = 0; j < LANDMARK_COUNT; j += 1) {
      landmarks[base + j * LM_STRIDE] = xs[j]! / aspect;
      landmarks[base + j * LM_STRIDE + 1] = ys[j]!;
      landmarks[base + j * LM_STRIDE + 2] = 0;
      landmarks[base + j * LM_STRIDE + 3] = visibility[j]!;
    }
  }

  return {
    version: 1,
    times,
    landmarks,
    world: null,
    detected,
    aspect,
    mirrored: false,
    model: 'synthetic-dancer',
    sampleFps: fps,
  };
}

/**
 * Dance time for a performance that alternates holds and eased moves: during a hold the dance
 * time stands still; during a move it advances by `danceSecPerMove` with zero speed at both ends.
 */
export function holdAndMoveWarp(options: {
  holdSec: number;
  moveSec: number;
  /** Dance seconds covered by one move. Default 0.9. */
  danceSecPerMove?: number;
  /** Default true: the sequence opens with a hold. */
  startWithHold?: boolean;
}): (timeSec: number) => number {
  const step = options.danceSecPerMove ?? 0.9;
  const cycle = options.holdSec + options.moveSec;
  const holdFirst = options.startWithHold ?? true;
  return (timeSec: number): number => {
    const t = Math.max(0, timeSec);
    const k = Math.floor(t / cycle);
    const phase = t - k * cycle;
    const moveStart = holdFirst ? options.holdSec : 0;
    const s = Math.min(1, Math.max(0, (phase - moveStart) / options.moveSec));
    return (k + s * s * (3 - 2 * s)) * step;
  };
}

/** The choreography's rest pose: every joint at its mean angle, upright, centred. */
export function neutralAngles(): DancerAngles {
  const angles = { lean: 0, hipX: 0, hipY: 0 } as DancerAngles;
  for (const key of ANGLE_KEYS) angles[key] = CHOREOGRAPHY[key].mean;
  return angles;
}

/**
 * An `adjust` function that replaces the choreography with key poses: pose i is held exactly
 * from `startSec` to `endSec`, and the body moves from one key pose to the next with an eased
 * (smoothstep) blend, so speed is zero at both ends of every move. Keys missing from a pose
 * take the neutral value. Ground truth for key-pose / hold / transition detection.
 */
export function poseTrack(
  holds: ReadonlyArray<{ startSec: number; endSec: number; pose: Partial<DancerAngles> }>,
): (angles: DancerAngles, timeSec: number) => void {
  const poses = holds.map((h) => ({ ...h, full: { ...neutralAngles(), ...h.pose } }));
  const keys = Object.keys(neutralAngles()) as Array<keyof DancerAngles>;
  return (angles, timeSec) => {
    if (poses.length === 0) return;
    let a = poses[0]!.full;
    let b = a;
    let s = 0;
    for (let i = 0; i < poses.length; i += 1) {
      const p = poses[i]!;
      if (timeSec <= p.endSec) {
        if (i > 0 && timeSec < p.startSec) {
          const q = poses[i - 1]!;
          const x = Math.min(1, Math.max(0, (timeSec - q.endSec) / (p.startSec - q.endSec)));
          a = q.full;
          b = p.full;
          s = x * x * (3 - 2 * x);
        } else {
          a = p.full;
          b = p.full;
        }
        break;
      }
      a = p.full;
      b = p.full;
    }
    for (const key of keys) angles[key] = a[key] + (b[key] - a[key]) * s;
  };
}
