import { LANDMARK_COUNT, LM, MAJOR_JOINTS } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';
import { clamp, median, smoothstep, wrapPi } from './math';
import { normalizeFrame } from './normalize';
import { resampleAtTimes } from './resample';
import { EXTENDED_POINT_COUNT, HIP_CENTRE, SEGMENTS, SEGMENT_COUNT, SHOULDER_CENTRE } from './segments';

/** One motion channel (velocity + speed) per major joint. */
export const SPEED_CHANNELS = MAJOR_JOINTS.length;

/** The robust torso length follows slow changes (walking towards the camera) over this half-window. */
const SCALE_WINDOW_SEC = 1;
/**
 * A segment whose projection is shorter than LOW torso lengths points at the camera: its 2D
 * direction is noise, so it gets no weight. Full weight from HIGH upwards.
 */
const SEGMENT_LENGTH_LOW = 0.1;
const SEGMENT_LENGTH_HIGH = 0.25;
/** The shoulder line must span this share of the torso length before its left/right order is read. */
const FACING_MIN_EXTENT = 0.25;

export interface PreparedSequence {
  count: number;
  fps: number;
  /** 1 = backed by a real detection near this time (not merely interpolated across a gap). */
  detected: Uint8Array;
  /** 1 = detected AND shoulders and hips trusted, so the frame could be normalised. */
  valid: Uint8Array;
  /** count × 35 × 2: hip-centred, robust-torso-normalised, lightly smoothed in time. */
  points: Float32Array;
  /** count × 35 */
  vis: Float32Array;
  /** count × SEGMENT_COUNT: direction of each segment in radians. */
  segAngle: Float32Array;
  /** count × SEGMENT_COUNT: 0 = not measurable, else visibility × projected-length confidence. */
  segWeight: Float32Array;
  /**
   * count × SEGMENT_COUNT: estimated jitter of the segment direction in radians (how far the
   * direction of the un-smoothed landmarks strays from the smoothed one, rescaled to the noise that
   * survives the smoothing). 0 where the segment is not measurable.
   */
  segNoise: Float32Array;
  /** count × SPEED_CHANNELS × 2: joint velocity (x, y) in torso lengths per second, NaN where unknown. */
  velocity: Float32Array;
  /** count × SPEED_CHANNELS: joint speed (length of the velocity), NaN where unknown. */
  speed: Float32Array;
  /** (shoulder width + hip width) / torso length; small when the body is side-on. NaN when invalid. */
  widthRatio: Float32Array;
  /** Sign of leftShoulder.x − rightShoulder.x (+1 facing the camera, −1 facing away), 0 when unclear. */
  facing: Int8Array;
}

const KERNEL_5: readonly number[] = [1, 4, 6, 4, 1];
const KERNEL_3: readonly number[] = [1, 2, 1];
const KERNEL_1: readonly number[] = [1];

function smoothingKernel(fps: number): readonly number[] {
  if (fps >= 15) return KERNEL_5;
  if (fps >= 8) return KERNEL_3;
  return KERNEL_1;
}

/**
 * For white landmark noise, |raw − smoothed| has a known size relative to the noise left in the
 * smoothed signal. These factors convert the former into the latter:
 *   5 taps: residual² = (1 − 2·6/16 + 70/256)·σ², kept² = 70/256·σ² → 0.723
 *   3 taps: residual² = kept² = 6/16·σ² → 1
 *   no smoothing: the residual is taken against a 3-tap copy and all of σ is kept → 1.633
 */
function residualToNoise(kernel: readonly number[]): number {
  if (kernel === KERNEL_5) return 0.723;
  if (kernel === KERNEL_3) return 1;
  return 1.633;
}

/**
 * Weighted moving average over time. Invalid neighbours are left out and the kernel renormalised;
 * a frame that is itself invalid stays empty.
 */
function smoothInTime(
  raw: Float32Array,
  valid: Uint8Array,
  count: number,
  stride: number,
  kernel: readonly number[],
): Float32Array {
  const out = new Float32Array(count * stride);
  const reach = (kernel.length - 1) / 2;
  for (let k = 0; k < count; k += 1) {
    if (valid[k] !== 1) continue;
    const p = k * stride;
    let total = 0;
    for (let d = -reach; d <= reach; d += 1) {
      const i = k + d;
      if (i < 0 || i >= count || valid[i] !== 1) continue;
      const w = kernel[d + reach]!;
      total += w;
      const q = i * stride;
      for (let c = 0; c < stride; c += 1) out[p + c] = out[p + c]! + raw[q + c]! * w;
    }
    for (let c = 0; c < stride; c += 1) out[p + c] = out[p + c]! / total;
  }
  return out;
}

/**
 * Resamples `seq` on the grid startSec + k / fps (k = 0 … count−1) and derives everything the
 * comparison needs: normalised points, limb directions with confidence weights and jitter
 * estimates, and per-joint velocities.
 */
export function prepareSequence(
  seq: PoseSequence,
  startSec: number,
  count: number,
  fps: number,
  opts: { mirror: boolean; minVisibility: number },
): PreparedSequence {
  const times = new Float64Array(count);
  for (let k = 0; k < count; k += 1) times[k] = startSec + k / fps;
  return prepareAtTimes(seq, times, fps, opts);
}

/**
 * Like {@link prepareSequence}, but reads the sequence at explicit, ascending times that are
 * NOMINALLY 1 / fps apart (a gently warped grid). Velocities assume the nominal spacing.
 */
export function prepareAtTimes(
  seq: PoseSequence,
  times: Float64Array,
  fps: number,
  opts: { mirror: boolean; minVisibility: number },
): PreparedSequence {
  const count = times.length;
  const { sequence, supported } = resampleAtTimes(seq, times, fps);

  const stride = EXTENDED_POINT_COUNT * 2;
  const detected = new Uint8Array(count);
  const valid = new Uint8Array(count);
  const raw = new Float32Array(count * stride);
  const vis = new Float32Array(count * EXTENDED_POINT_COUNT);
  const torso = new Float64Array(count).fill(Number.NaN);

  for (let k = 0; k < count; k += 1) {
    if (supported[k] !== 1 || sequence.detected[k] !== 1) continue;
    detected[k] = 1;
    const frame = normalizeFrame(sequence, k, opts);
    if (!frame.valid) continue;
    valid[k] = 1;
    torso[k] = frame.scale;
    raw.set(frame.points, k * stride);
    vis.set(frame.vis, k * EXTENDED_POINT_COUNT);
    const p = k * stride;
    raw[p + SHOULDER_CENTRE * 2] = (frame.points[LM.LEFT_SHOULDER * 2]! + frame.points[LM.RIGHT_SHOULDER * 2]!) / 2;
    raw[p + SHOULDER_CENTRE * 2 + 1] =
      (frame.points[LM.LEFT_SHOULDER * 2 + 1]! + frame.points[LM.RIGHT_SHOULDER * 2 + 1]!) / 2;
    // The hip centre is the origin by construction; raw stays 0 there.
    const v = k * EXTENDED_POINT_COUNT;
    vis[v + SHOULDER_CENTRE] = Math.min(frame.vis[LM.LEFT_SHOULDER]!, frame.vis[LM.RIGHT_SHOULDER]!);
    vis[v + HIP_CENTRE] = Math.min(frame.vis[LM.LEFT_HIP]!, frame.vis[LM.RIGHT_HIP]!);
  }

  // Robust unit of length: a running median of the torso length, held near the window's overall
  // median, so one frame with a collapsed torso (a bad detection, a deep forward bend) cannot blow
  // the coordinates up. Directions do not depend on it; speeds do.
  const overall = median(torso);
  if (Number.isFinite(overall) && overall > 0) {
    const half = Math.max(1, Math.round(SCALE_WINDOW_SEC * fps));
    const nearby: number[] = [];
    for (let k = 0; k < count; k += 1) {
      if (valid[k] !== 1) continue;
      nearby.length = 0;
      const from = Math.max(0, k - half);
      const to = Math.min(count - 1, k + half);
      for (let i = from; i <= to; i += 1) {
        if (valid[i] === 1) nearby.push(torso[i]!);
      }
      const unit = clamp(median(nearby), 0.5 * overall, 2 * overall);
      const factor = torso[k]! / unit;
      const p = k * stride;
      for (let c = 0; c < stride; c += 1) raw[p + c] = raw[p + c]! * factor;
    }
  }

  // Light temporal smoothing against landmark jitter.
  const kernel = smoothingKernel(fps);
  const points = smoothInTime(raw, valid, count, stride, kernel);
  // What the jitter estimate compares the raw landmarks with (needs a real smoothing).
  const noiseReference = kernel === KERNEL_1 ? smoothInTime(raw, valid, count, stride, KERNEL_3) : points;
  const noiseFactor = residualToNoise(kernel);

  const segAngle = new Float32Array(count * SEGMENT_COUNT);
  const segWeight = new Float32Array(count * SEGMENT_COUNT);
  const segNoise = new Float32Array(count * SEGMENT_COUNT);
  const widthRatio = new Float32Array(count).fill(Number.NaN);
  const facing = new Int8Array(count);
  for (let k = 0; k < count; k += 1) {
    if (valid[k] !== 1) continue;
    const p = k * stride;
    const v = k * EXTENDED_POINT_COUNT;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const def = SEGMENTS[s]!;
      const dx = points[p + def.to * 2]! - points[p + def.from * 2]!;
      const dy = points[p + def.to * 2 + 1]! - points[p + def.from * 2 + 1]!;
      const length = Math.hypot(dx, dy);
      const visibility = Math.min(vis[v + def.from]!, vis[v + def.to]!);
      if (!Number.isFinite(length) || !(visibility >= opts.minVisibility)) continue;
      const weight = Math.min(1, visibility) * smoothstep(length, SEGMENT_LENGTH_LOW, SEGMENT_LENGTH_HIGH);
      segAngle[k * SEGMENT_COUNT + s] = Math.atan2(dy, dx);
      segWeight[k * SEGMENT_COUNT + s] = weight;
      if (weight <= 0) continue;
      const rawAngle = Math.atan2(
        raw[p + def.to * 2 + 1]! - raw[p + def.from * 2 + 1]!,
        raw[p + def.to * 2]! - raw[p + def.from * 2]!,
      );
      const reference = Math.atan2(
        noiseReference[p + def.to * 2 + 1]! - noiseReference[p + def.from * 2 + 1]!,
        noiseReference[p + def.to * 2]! - noiseReference[p + def.from * 2]!,
      );
      const residual = Math.abs(wrapPi(rawAngle - reference));
      if (Number.isFinite(residual)) segNoise[k * SEGMENT_COUNT + s] = residual * noiseFactor;
    }
    const sx = points[p + LM.LEFT_SHOULDER * 2]! - points[p + LM.RIGHT_SHOULDER * 2]!;
    const sy = points[p + LM.LEFT_SHOULDER * 2 + 1]! - points[p + LM.RIGHT_SHOULDER * 2 + 1]!;
    const hx = points[p + LM.LEFT_HIP * 2]! - points[p + LM.RIGHT_HIP * 2]!;
    const hy = points[p + LM.LEFT_HIP * 2 + 1]! - points[p + LM.RIGHT_HIP * 2 + 1]!;
    const spine = Math.hypot(
      points[p + SHOULDER_CENTRE * 2]! - points[p + HIP_CENTRE * 2]!,
      points[p + SHOULDER_CENTRE * 2 + 1]! - points[p + HIP_CENTRE * 2 + 1]!,
    );
    if (spine > 1e-6) {
      widthRatio[k] = (Math.hypot(sx, sy) + Math.hypot(hx, hy)) / spine;
      if (Math.abs(sx) >= FACING_MIN_EXTENT * spine) facing[k] = sx > 0 ? 1 : -1;
    }
  }

  // Joint velocities: central difference of the smoothed, hip-centred positions. Hip-centred on
  // purpose: a camera pan or the performer drifting through the picture is not a dance move.
  const velocity = new Float32Array(count * SPEED_CHANNELS * 2).fill(Number.NaN);
  const speed = new Float32Array(count * SPEED_CHANNELS).fill(Number.NaN);
  const trusted = (k: number, joint: number): boolean =>
    k >= 0 && k < count && valid[k] === 1 && vis[k * EXTENDED_POINT_COUNT + joint]! >= opts.minVisibility;
  for (let k = 0; k < count; k += 1) {
    if (valid[k] !== 1) continue;
    for (let c = 0; c < SPEED_CHANNELS; c += 1) {
      const joint = MAJOR_JOINTS[c]!;
      if (joint >= LANDMARK_COUNT || !trusted(k, joint)) continue;
      const before = trusted(k - 1, joint) ? k - 1 : k;
      const after = trusted(k + 1, joint) ? k + 1 : k;
      if (after === before) continue;
      const a = before * stride + joint * 2;
      const b = after * stride + joint * 2;
      const perSecond = fps / (after - before);
      const vx = (points[b]! - points[a]!) * perSecond;
      const vy = (points[b + 1]! - points[a + 1]!) * perSecond;
      if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
      velocity[(k * SPEED_CHANNELS + c) * 2] = vx;
      velocity[(k * SPEED_CHANNELS + c) * 2 + 1] = vy;
      speed[k * SPEED_CHANNELS + c] = Math.hypot(vx, vy);
    }
  }

  return { count, fps, detected, valid, points, vis, segAngle, segWeight, segNoise, velocity, speed, widthRatio, facing };
}
