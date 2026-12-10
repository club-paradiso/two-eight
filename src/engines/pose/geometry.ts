/**
 * Conversions between the model's landmark objects and the engine's flat typed arrays,
 * plus the box / score helpers that make a `PoseDetection`.
 */
import { LANDMARK_COUNT, LM_STRIDE, MAJOR_JOINTS, WORLD_STRIDE, type PoseBox, type PoseDetection } from './types';

export interface LandmarkLike {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

/** A landmark counts as "visible" for the box at or above this visibility. */
export const VISIBLE_THRESHOLD = 0.5;

function finite(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 33 landmark objects → Float32Array(33 × 4) of x, y, z, visibility. Missing points stay zero. */
export function packLandmarks(points: readonly LandmarkLike[]): Float32Array {
  const out = new Float32Array(LANDMARK_COUNT * LM_STRIDE);
  const n = Math.min(points.length, LANDMARK_COUNT);
  for (let i = 0; i < n; i += 1) {
    const p = points[i]!;
    const o = i * LM_STRIDE;
    out[o] = finite(p.x);
    out[o + 1] = finite(p.y);
    out[o + 2] = finite(p.z);
    out[o + 3] = Math.min(1, Math.max(0, finite(p.visibility)));
  }
  return out;
}

/** 33 world landmark objects → Float32Array(33 × 3) of x, y, z in metres. */
export function packWorld(points: readonly LandmarkLike[]): Float32Array {
  const out = new Float32Array(LANDMARK_COUNT * WORLD_STRIDE);
  const n = Math.min(points.length, LANDMARK_COUNT);
  for (let i = 0; i < n; i += 1) {
    const p = points[i]!;
    const o = i * WORLD_STRIDE;
    out[o] = finite(p.x);
    out[o + 1] = finite(p.y);
    out[o + 2] = finite(p.z);
  }
  return out;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Normalised bounding box of the landmarks with visibility >= `minVisibility`, clamped to
 * the frame. When fewer than two landmarks pass, all 33 are used instead (the model still
 * places occluded points plausibly, and a box is needed for person selection).
 */
export function boxFromLandmarks(landmarks: Float32Array, minVisibility = VISIBLE_THRESHOLD): PoseBox {
  const compute = (threshold: number): PoseBox | null => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let count = 0;
    for (let i = 0; i < LANDMARK_COUNT; i += 1) {
      const o = i * LM_STRIDE;
      if ((landmarks[o + 3] ?? 0) < threshold) continue;
      const x = landmarks[o] ?? 0;
      const y = landmarks[o + 1] ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count += 1;
    }
    if (count < 2) return null;
    const x0 = clamp01(minX);
    const y0 = clamp01(minY);
    return [x0, y0, clamp01(maxX) - x0, clamp01(maxY) - y0];
  };
  return compute(minVisibility) ?? compute(-Infinity) ?? [0, 0, 0, 0];
}

/** Mean visibility of the 12 major joints (shoulders … ankles), 0..1. */
export function majorJointScore(landmarks: Float32Array): number {
  let sum = 0;
  for (const joint of MAJOR_JOINTS) sum += landmarks[joint * LM_STRIDE + 3] ?? 0;
  return sum / MAJOR_JOINTS.length;
}

export function makeDetection(landmarks: Float32Array, world: Float32Array | null): PoseDetection {
  return { landmarks, world, box: boxFromLandmarks(landmarks), score: majorJointScore(landmarks) };
}

export function boxArea(box: PoseBox): number {
  return Math.max(0, box[2]) * Math.max(0, box[3]);
}

export function boxCentre(box: PoseBox): [number, number] {
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

/** Intersection over union of two normalised boxes (0 when either is empty). */
export function boxIou(a: PoseBox, b: PoseBox): number {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}
