import { LANDMARK_COUNT, LM, LM_STRIDE, MIRROR_PAIRS } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';
import type { NormalizedFrame } from './types';

export const DEFAULT_MIN_VISIBILITY = 0.5;

/** A torso shorter than this (isotropic image units) cannot serve as a unit of length. */
const MIN_TORSO_LENGTH = 1e-6;

function invalidFrame(): NormalizedFrame {
  return {
    points: new Float32Array(LANDMARK_COUNT * 2),
    vis: new Float32Array(LANDMARK_COUNT),
    valid: false,
    scale: 0,
    cx: 0,
    cy: 0,
  };
}

/**
 * Puts one frame into a camera-independent frame of reference:
 * isotropic coordinates (x × aspect), origin at the hip centre, unit = torso length
 * (shoulder centre to hip centre). Position in the picture and distance to the camera drop out.
 *
 * `mirror` produces the mirror image of the performer: x is flipped across the picture AND
 * left/right landmarks swap, so a mirrored left arm is compared as a right arm.
 *
 * The frame is `valid` only when a person was detected and both shoulders and both hips reach
 * `minVisibility`. An undetected frame returns zeros with `scale` 0. A detected frame whose torso
 * is not trusted still carries best-effort points (for drawing), but `valid` is false.
 */
export function normalizeFrame(
  seq: PoseSequence,
  frameIndex: number,
  opts?: { mirror?: boolean; minVisibility?: number },
): NormalizedFrame {
  const out = invalidFrame();
  const frames = Math.min(seq.times.length, seq.detected.length);
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= frames) return out;
  if (seq.detected[frameIndex] !== 1) return out;
  const base = frameIndex * LANDMARK_COUNT * LM_STRIDE;
  if (seq.landmarks.length < base + LANDMARK_COUNT * LM_STRIDE) return out;

  const aspect = seq.aspect > 0 && Number.isFinite(seq.aspect) ? seq.aspect : 1;
  const mirror = opts?.mirror === true;
  const minVisibility = opts?.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const { points, vis } = out;

  for (let j = 0; j < LANDMARK_COUNT; j += 1) {
    const p = base + j * LM_STRIDE;
    const x = seq.landmarks[p]! * aspect;
    points[j * 2] = mirror ? aspect - x : x;
    points[j * 2 + 1] = seq.landmarks[p + 1]!;
    vis[j] = seq.landmarks[p + 3]!;
  }
  if (mirror) {
    for (const [a, b] of MIRROR_PAIRS) {
      const ax = points[a * 2]!;
      const ay = points[a * 2 + 1]!;
      points[a * 2] = points[b * 2]!;
      points[a * 2 + 1] = points[b * 2 + 1]!;
      points[b * 2] = ax;
      points[b * 2 + 1] = ay;
      const av = vis[a]!;
      vis[a] = vis[b]!;
      vis[b] = av;
    }
  }

  const hipX = (points[LM.LEFT_HIP * 2]! + points[LM.RIGHT_HIP * 2]!) / 2;
  const hipY = (points[LM.LEFT_HIP * 2 + 1]! + points[LM.RIGHT_HIP * 2 + 1]!) / 2;
  const shoulderX = (points[LM.LEFT_SHOULDER * 2]! + points[LM.RIGHT_SHOULDER * 2]!) / 2;
  const shoulderY = (points[LM.LEFT_SHOULDER * 2 + 1]! + points[LM.RIGHT_SHOULDER * 2 + 1]!) / 2;
  const torso = Math.hypot(shoulderX - hipX, shoulderY - hipY);

  if (!Number.isFinite(torso) || torso <= MIN_TORSO_LENGTH) {
    points.fill(0);
    return out;
  }

  for (let j = 0; j < LANDMARK_COUNT; j += 1) {
    points[j * 2] = (points[j * 2]! - hipX) / torso;
    points[j * 2 + 1] = (points[j * 2 + 1]! - hipY) / torso;
  }
  out.scale = torso;
  out.cx = hipX;
  out.cy = hipY;
  out.valid =
    vis[LM.LEFT_SHOULDER]! >= minVisibility &&
    vis[LM.RIGHT_SHOULDER]! >= minVisibility &&
    vis[LM.LEFT_HIP]! >= minVisibility &&
    vis[LM.RIGHT_HIP]! >= minVisibility;
  return out;
}
