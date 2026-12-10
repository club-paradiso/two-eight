import { LANDMARK_COUNT, LM_STRIDE, WORLD_STRIDE } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';
import { median } from './math';

/** Detected neighbours further apart than this are not bridged: the frames between stay undetected. */
export const MAX_INTERPOLATION_GAP_SEC = 0.4;

/** Tolerance for float32 time stamps. */
const TIME_EPS = 1e-4;
const FRAME_LM = LANDMARK_COUNT * LM_STRIDE;
const FRAME_WORLD = LANDMARK_COUNT * WORLD_STRIDE;

/** Typical spacing of the sequence's samples in seconds (median step). NaN when unknown. */
export function frameIntervalSec(seq: PoseSequence): number {
  const n = seq.times.length;
  if (n >= 2) {
    const steps: number[] = [];
    for (let i = 1; i < n; i += 1) {
      const step = seq.times[i]! - seq.times[i - 1]!;
      if (step > 0) steps.push(step);
    }
    const m = median(steps);
    if (Number.isFinite(m) && m > 0) return m;
  }
  return seq.sampleFps > 0 ? 1 / seq.sampleFps : Number.NaN;
}

/** Number of samples `resampleSequence` produces for a range (both ends inclusive). */
export function sampleCount(startSec: number, endSec: number, fps: number): number {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || !Number.isFinite(fps)) return 0;
  if (fps <= 0 || endSec < startSec) return 0;
  return Math.floor((endSec - startSec) * fps + 1e-6) + 1;
}

export interface ResampleResult {
  sequence: PoseSequence;
  /**
   * 1 where the source frame nearest in time is a real detection (at most one source step away).
   * Interpolation keeps a pose continuous across short dropouts, but it is not evidence:
   * validity accounting in `comparePoses` uses this flag, so a recording whose detector failed
   * on most frames cannot look well covered just because the gaps were short.
   */
  supported: Uint8Array;
}

/**
 * Reads a sequence at arbitrary times.
 *
 *  - Between two detected source frames at most {@link MAX_INTERPOLATION_GAP_SEC} apart: linear
 *    interpolation of x, y, z (and world). Visibility takes the LOWER of the two neighbours,
 *    because a blend with an untrusted position is not more trustworthy than that position.
 *  - Within half a source step of a detected frame: that frame is held (covers the sequence ends).
 *  - Otherwise the output frame is undetected (all zeros).
 */
export function resampleAtTimes(seq: PoseSequence, times: ArrayLike<number>, fps: number): ResampleResult {
  const count = times.length;
  const sourceCount = Math.min(seq.times.length, seq.detected.length, Math.floor(seq.landmarks.length / FRAME_LM));
  const sourceWorld = seq.world && seq.world.length >= sourceCount * FRAME_WORLD ? seq.world : null;

  const outTimes = new Float32Array(count);
  const landmarks = new Float32Array(count * FRAME_LM);
  const world = sourceWorld ? new Float32Array(count * FRAME_WORLD) : null;
  const detected = new Uint8Array(count);
  const supported = new Uint8Array(count);
  for (let k = 0; k < count; k += 1) outTimes[k] = times[k]!;

  const sequence: PoseSequence = {
    version: 1,
    times: outTimes,
    landmarks,
    world,
    detected,
    aspect: seq.aspect,
    mirrored: seq.mirrored,
    model: seq.model,
    sampleFps: fps,
  };
  if (sourceCount === 0 || count === 0) return { sequence, supported };

  // Index of the nearest detected frame at or before / at or after each source frame (−1 = none).
  const prevDetected = new Int32Array(sourceCount);
  const nextDetected = new Int32Array(sourceCount);
  let last = -1;
  for (let i = 0; i < sourceCount; i += 1) {
    if (seq.detected[i] === 1) last = i;
    prevDetected[i] = last;
  }
  last = -1;
  for (let i = sourceCount - 1; i >= 0; i -= 1) {
    if (seq.detected[i] === 1) last = i;
    nextDetected[i] = last;
  }

  const step = frameIntervalSec(seq);
  const holdTolerance = (Number.isFinite(step) ? 0.5 * step : 0) + TIME_EPS;
  const supportTolerance = (Number.isFinite(step) ? step : 0) + TIME_EPS;

  const copyFrame = (k: number, i: number): void => {
    landmarks.set(seq.landmarks.subarray(i * FRAME_LM, (i + 1) * FRAME_LM), k * FRAME_LM);
    if (world && sourceWorld) {
      world.set(sourceWorld.subarray(i * FRAME_WORLD, (i + 1) * FRAME_WORLD), k * FRAME_WORLD);
    }
    detected[k] = 1;
  };

  for (let k = 0; k < count; k += 1) {
    const t = times[k]!;
    if (!Number.isFinite(t)) continue;

    // ge = first source frame at or after t (may be sourceCount); le = last at or before t (may be −1).
    let lo = 0;
    let hi = sourceCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (seq.times[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    const ge = lo;
    const le = ge < sourceCount && seq.times[ge]! <= t ? ge : ge - 1;

    let nearest = -1;
    if (le >= 0 && ge < sourceCount) nearest = t - seq.times[le]! <= seq.times[ge]! - t ? le : ge;
    else if (le >= 0) nearest = le;
    else if (ge < sourceCount) nearest = ge;
    if (nearest >= 0 && seq.detected[nearest] === 1 && Math.abs(seq.times[nearest]! - t) <= supportTolerance) {
      supported[k] = 1;
    }

    const i0 = le >= 0 ? prevDetected[le]! : -1;
    const i1 = ge < sourceCount ? nextDetected[ge]! : -1;
    const t0 = i0 >= 0 ? seq.times[i0]! : Number.NaN;
    const t1 = i1 >= 0 ? seq.times[i1]! : Number.NaN;

    if (i0 >= 0 && i0 === i1) {
      copyFrame(k, i0);
    } else if (i0 >= 0 && i1 >= 0 && t1 - t0 <= MAX_INTERPOLATION_GAP_SEC + TIME_EPS && t1 > t0) {
      const alpha = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
      const a = i0 * FRAME_LM;
      const b = i1 * FRAME_LM;
      const o = k * FRAME_LM;
      for (let j = 0; j < LANDMARK_COUNT; j += 1) {
        const p = j * LM_STRIDE;
        for (let c = 0; c < 3; c += 1) {
          const va = seq.landmarks[a + p + c]!;
          landmarks[o + p + c] = va + (seq.landmarks[b + p + c]! - va) * alpha;
        }
        landmarks[o + p + 3] = Math.min(seq.landmarks[a + p + 3]!, seq.landmarks[b + p + 3]!);
      }
      if (world && sourceWorld) {
        const wa = i0 * FRAME_WORLD;
        const wb = i1 * FRAME_WORLD;
        const wo = k * FRAME_WORLD;
        for (let c = 0; c < FRAME_WORLD; c += 1) {
          const va = sourceWorld[wa + c]!;
          world[wo + c] = va + (sourceWorld[wb + c]! - va) * alpha;
        }
      }
      detected[k] = 1;
    } else if (i0 >= 0 && t - t0 <= holdTolerance) {
      copyFrame(k, i0);
    } else if (i1 >= 0 && t1 - t <= holdTolerance) {
      copyFrame(k, i1);
    }
  }

  return { sequence, supported };
}

/**
 * Resamples `seq` to a fixed rate over [startSec, endSec] (both inclusive when the range is a
 * whole number of steps). Linear interpolation between detected neighbours; gaps longer than
 * 0.4 s stay undetected. Output times are startSec + k / fps.
 */
export function resampleSequence(seq: PoseSequence, startSec: number, endSec: number, fps: number): PoseSequence {
  const count = sampleCount(startSec, endSec, fps);
  const times = new Float64Array(count);
  for (let k = 0; k < count; k += 1) times[k] = startSec + k / fps;
  return resampleAtTimes(seq, times, fps).sequence;
}
