import type { PoseSequence } from '@/engines/pose/types';
import type { CountLabel, CountLabeller } from './types';
import { clamp, clamp01, median } from './math';
import { DEFAULT_MIN_VISIBILITY } from './normalize';
import { prepareSequence, SPEED_CHANNELS } from './prepare';
import { frameIntervalSec } from './resample';

export const MAX_RESAMPLE_FPS = 20;
export const MIN_RESAMPLE_FPS = 5;

/**
 * Speed envelopes whose spread (standard deviation, torso lengths per second) stays below this
 * carry no timing information: nothing moves, so there is nothing to be early or late with.
 */
const MIN_ENVELOPE_STD = 0.05;
/** A lag is only tried when this share of the window's frames still has a partner at that lag. */
const MIN_SUPPORT_SHARE = 0.5;
/** Below this confidence the lag is reported as null instead of a number. */
export const MIN_LAG_CONFIDENCE = 0.25;
/** Another correlation peak this far (seconds) from the best one counts as a rival. */
const RIVAL_PEAK_DISTANCE_SEC = 0.15;

export interface LagEstimate {
  /** Positive = `b` does the same thing later than `a`. null when it cannot be estimated. */
  lagSec: number | null;
  /** 0..1 */
  confidence: number;
}

const NO_LAG: LagEstimate = { lagSec: null, confidence: 0 };

/** Common resampling rate: as high as useful (20 fps), but never above what a source actually has. */
export function chooseResampleFps(...sequences: PoseSequence[]): number {
  let fps = MAX_RESAMPLE_FPS;
  for (const seq of sequences) {
    const step = frameIntervalSec(seq);
    if (Number.isFinite(step) && step > 0) fps = Math.min(fps, 1 / step);
  }
  return Math.round(clamp(fps, MIN_RESAMPLE_FPS, MAX_RESAMPLE_FPS) * 1000) / 1000;
}

/** The motion signals of one prepared sequence that timing is read from. */
export interface MotionSignals {
  count: number;
  /** count × SPEED_CHANNELS, NaN = unknown. */
  speed: Float32Array;
  /** count × SPEED_CHANNELS × 2, NaN = unknown. */
  velocity: Float32Array;
}

/**
 * Finds the shift of `b` against `a` that best lines up their motion.
 *
 * Both sequences live on the same time grid. Frames [from, to) of `a` are compared with frames
 * [from + lag, to + lag) of `b` for every integer lag in ±maxLagFrames, over all (frame, joint)
 * pairs known on both sides. The score at a lag is the mean of two normalised correlations:
 *   - speed envelopes (Pearson, each joint's mean removed): do the joints speed up and slow
 *     down together? Tolerant of a wrong shape, but blind to direction.
 *   - velocity vectors (cosine): do the joints also move in the same direction? Far more
 *     specific, which keeps a merely periodic dance from matching itself one beat off.
 *
 * The peak is refined with a parabola through its neighbours (sub-frame resolution).
 *
 * Confidence = peak height × how far the peak stands above the typical score in the search
 * range × how clearly it beats the best rival peak × data coverage. The lag is null when nothing
 * moves, when the score is still rising at the edge of the search range (the true lag is outside
 * it), or when confidence is below `minConfidence` (default {@link MIN_LAG_CONFIDENCE}).
 */
export function searchLag(
  a: MotionSignals,
  b: MotionSignals,
  from: number,
  to: number,
  maxLagFrames: number,
  fps: number,
  minConfidence: number = MIN_LAG_CONFIDENCE,
): LagEstimate {
  const span = to - from;
  const count = Math.min(a.count, b.count);
  if (span < 4 || maxLagFrames < 0 || !(fps > 0)) return NO_LAG;

  // One lag beyond the range on each side, only to tell a real peak from a slope.
  const reach = maxLagFrames + 1;
  const lagCount = 2 * reach + 1;
  const corr = new Float64Array(lagCount).fill(Number.NaN);
  const frames = new Int32Array(lagCount);
  const minFrames = Math.max(4, Math.ceil(MIN_SUPPORT_SHARE * span));
  const hasPair = new Uint8Array(span);

  for (let li = 0; li < lagCount; li += 1) {
    const lag = li - reach;
    const tFrom = Math.max(from, -lag, 0);
    const tTo = Math.min(to, count - lag, count);
    hasPair.fill(0);
    let cross = 0;
    let energyA = 0;
    let energyB = 0;
    let dot = 0;
    let powerA = 0;
    let powerB = 0;
    let pairs = 0;
    for (let c = 0; c < SPEED_CHANNELS; c += 1) {
      let sumA = 0;
      let sumB = 0;
      let n = 0;
      for (let t = tFrom; t < tTo; t += 1) {
        const x = a.speed[t * SPEED_CHANNELS + c]!;
        const y = b.speed[(t + lag) * SPEED_CHANNELS + c]!;
        if (Number.isNaN(x) || Number.isNaN(y)) continue;
        sumA += x;
        sumB += y;
        n += 1;
      }
      if (n < 3) continue;
      const meanA = sumA / n;
      const meanB = sumB / n;
      for (let t = tFrom; t < tTo; t += 1) {
        const ia = t * SPEED_CHANNELS + c;
        const ib = (t + lag) * SPEED_CHANNELS + c;
        const x = a.speed[ia]!;
        const y = b.speed[ib]!;
        if (Number.isNaN(x) || Number.isNaN(y)) continue;
        const dx = x - meanA;
        const dy = y - meanB;
        cross += dx * dy;
        energyA += dx * dx;
        energyB += dy * dy;
        const ax = a.velocity[ia * 2]!;
        const ay = a.velocity[ia * 2 + 1]!;
        const bx = b.velocity[ib * 2]!;
        const by = b.velocity[ib * 2 + 1]!;
        dot += ax * bx + ay * by;
        powerA += ax * ax + ay * ay;
        powerB += bx * bx + by * by;
        hasPair[t - from] = 1;
      }
      pairs += n;
    }
    let paired = 0;
    for (let i = 0; i < span; i += 1) paired += hasPair[i]!;
    frames[li] = paired;
    if (paired < minFrames || pairs === 0) continue;
    if (Math.sqrt(energyA / pairs) < MIN_ENVELOPE_STD || Math.sqrt(energyB / pairs) < MIN_ENVELOPE_STD) continue;
    if (!(powerA > 0) || !(powerB > 0)) continue;
    corr[li] = 0.5 * (cross / Math.sqrt(energyA * energyB) + dot / Math.sqrt(powerA * powerB));
  }

  let best = -1;
  for (let li = 1; li < lagCount - 1; li += 1) {
    const r = corr[li]!;
    if (Number.isNaN(r)) continue;
    if (best < 0 || r > corr[best]!) best = li;
  }
  if (best < 0) return NO_LAG;
  const peak = corr[best]!;
  const left = corr[best - 1]!;
  const right = corr[best + 1]!;
  // Still rising at the edge of the allowed range: whatever the true lag is, it is not in here.
  if (best === 1 && left > peak) return NO_LAG;
  if (best === lagCount - 2 && right > peak) return NO_LAG;

  let fraction = 0;
  if (!Number.isNaN(left) && !Number.isNaN(right)) {
    const curvature = left - 2 * peak + right;
    if (curvature < 0) fraction = clamp((0.5 * (left - right)) / curvature, -0.5, 0.5);
  }

  const inRange: number[] = [];
  for (let li = 1; li < lagCount - 1; li += 1) {
    if (!Number.isNaN(corr[li]!)) inRange.push(corr[li]!);
  }
  const typical = median(inRange);

  const rivalDistance = Math.max(2, Math.round(RIVAL_PEAK_DISTANCE_SEC * fps));
  let rival = Number.NEGATIVE_INFINITY;
  for (let li = 1; li < lagCount - 1; li += 1) {
    if (Math.abs(li - best) < rivalDistance) continue;
    const r = corr[li]!;
    if (Number.isNaN(r)) continue;
    const before = corr[li - 1]!;
    const after = corr[li + 1]!;
    const isLocalMax = (Number.isNaN(before) || r >= before) && (Number.isNaN(after) || r >= after);
    if (isLocalMax && r > rival) rival = r;
  }

  const height = clamp01((peak - 0.25) / 0.5);
  const standout = inRange.length >= 3 ? clamp01((peak - typical) / 0.3) : 0;
  const unambiguous = rival === Number.NEGATIVE_INFINITY ? 1 : clamp01((peak - rival) / 0.15);
  const coverage = clamp01(frames[best]! / Math.max(minFrames, fps));
  const confidence = height * standout * unambiguous * coverage;
  if (!(confidence >= minConfidence)) return { lagSec: null, confidence };
  return { lagSec: (best - reach + fraction) / fps, confidence };
}

/**
 * Estimates how many seconds `b` lags behind `a` (positive = `b` moves later) by cross-correlating
 * their motion (per-joint speed envelopes and velocities, see {@link searchLag}) over the time
 * range both cover. Used to auto-align a recording with its reference.
 *
 * Both sequences are read on ONE time axis: shift `times` beforehand when the recording has a
 * known nominal offset. `mirrorB` compares against the mirror image of `b`. Returns a null lag
 * when the peak is not clearly above the rest, when nothing moves, or when the sequences overlap
 * for less than a second.
 */
export function estimateLag(
  a: PoseSequence,
  b: PoseSequence,
  opts: { maxLagSec: number; fps?: number; mirrorB?: boolean; minVisibility?: number; minConfidence?: number },
): { lagSec: number | null; confidence: number } {
  const countA = a.times.length;
  const countB = b.times.length;
  if (countA === 0 || countB === 0) return { ...NO_LAG };
  if (!Number.isFinite(opts.maxLagSec) || opts.maxLagSec < 0) return { ...NO_LAG };

  const requested = opts.fps;
  const fps =
    requested !== undefined && Number.isFinite(requested) && requested > 0
      ? Math.min(requested, chooseResampleFps(a, b))
      : chooseResampleFps(a, b);

  const start = Math.max(a.times[0]!, b.times[0]!);
  const end = Math.min(a.times[countA - 1]!, b.times[countB - 1]!);
  if (!(end - start >= 1)) return { ...NO_LAG };

  const frames = Math.floor((end - start) * fps + 1e-6) + 1;
  const maxLagFrames = Math.ceil(opts.maxLagSec * fps - 1e-9);
  const pad = maxLagFrames + 2;
  const count = frames + 2 * pad;
  const gridStart = start - pad / fps;
  const minVisibility = opts.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const pa = prepareSequence(a, gridStart, count, fps, { mirror: false, minVisibility });
  const pb = prepareSequence(b, gridStart, count, fps, { mirror: opts.mirrorB === true, minVisibility });
  const estimate = searchLag(pa, pb, pad, pad + frames, maxLagFrames, fps, opts.minConfidence ?? MIN_LAG_CONFIDENCE);
  return { lagSec: estimate.lagSec, confidence: estimate.confidence };
}

export interface WindowRange {
  startSec: number;
  endSec: number;
}

const FIXED_WINDOW_SEC = 2;
const FIXED_WINDOW_HOP_SEC = 1;
/** A window must be at least this long for a correlation over ±maxLag to mean anything. */
const MIN_BEAT_WINDOW_SEC = 1.5;
const MIN_PARTIAL_WINDOW_SEC = 1;

/**
 * Windows for local timing and range measurements.
 * With beats: one window per 4 beats (8, 16 … when four beats are shorter than 1.5 s), aligned to
 * the first beat inside the range; a lead-in or tail of at least 1 s gets its own window.
 * Without beats: 2 s windows hopping 1 s (50 % overlap), the last one flush with the end.
 */
export function buildWindows(startSec: number, endSec: number, beatTimesSec?: readonly number[]): WindowRange[] {
  const duration = endSec - startSec;
  if (!(duration > 0)) return [];
  const eps = 1e-6;

  const beats: number[] = [];
  if (beatTimesSec) {
    const sorted = beatTimesSec.filter((t) => Number.isFinite(t)).sort((x, y) => x - y);
    for (const t of sorted) {
      if (t < startSec - eps || t > endSec + eps) continue;
      if (beats.length === 0 || t - beats[beats.length - 1]! > 1e-3) beats.push(t);
    }
  }

  if (beats.length >= 5) {
    const steps: number[] = [];
    for (let i = 1; i < beats.length; i += 1) steps.push(beats[i]! - beats[i - 1]!);
    const beat = median(steps);
    let per = 4;
    while (per * beat < MIN_BEAT_WINDOW_SEC && per < 64) per *= 2;
    if (beats.length > per) {
      const windows: WindowRange[] = [];
      const first = beats[0]!;
      if (first - startSec >= MIN_PARTIAL_WINDOW_SEC) windows.push({ startSec, endSec: first });
      let i = 0;
      for (; i + per < beats.length; i += per) windows.push({ startSec: beats[i]!, endSec: beats[i + per]! });
      const tail = beats[i]!;
      if (endSec - tail >= MIN_PARTIAL_WINDOW_SEC) windows.push({ startSec: tail, endSec });
      return windows;
    }
  }

  if (duration <= FIXED_WINDOW_SEC + eps) return [{ startSec, endSec }];
  const windows: WindowRange[] = [];
  let s = startSec;
  for (; s + FIXED_WINDOW_SEC <= endSec + eps; s += FIXED_WINDOW_HOP_SEC) {
    windows.push({ startSec: s, endSec: Math.min(endSec, s + FIXED_WINDOW_SEC) });
  }
  const covered = windows[windows.length - 1]!.endSec;
  if (endSec - covered > 0.25) windows.push({ startSec: endSec - FIXED_WINDOW_SEC, endSec });
  return windows;
}

/** Probe step when looking for count changes, seconds (shorter than any danceable beat). */
const COUNT_PROBE_SEC = 0.05;

function sameCount(a: CountLabel | null, b: CountLabel | null): boolean {
  if (a === null || b === null) return a === b;
  return a.count === b.count && a.phrase === b.phrase;
}

/**
 * Beat times inside [startSec, endSec], recovered from a count labeller: every place where the
 * label changes is a beat (refined by bisection to 1 ms). Used to align timing windows with
 * counts when the caller has a count grid but no beat list.
 */
export function beatsFromCounter(countAt: CountLabeller, startSec: number, endSec: number): number[] {
  const beats: number[] = [];
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || !(endSec > startSec)) return beats;
  const steps = Math.ceil((endSec - startSec) / COUNT_PROBE_SEC);
  let t0 = startSec - COUNT_PROBE_SEC;
  let c0 = countAt(t0);
  for (let i = 0; i <= steps; i += 1) {
    const t1 = Math.min(endSec, startSec + i * COUNT_PROBE_SEC);
    const c1 = countAt(t1);
    if (!sameCount(c0, c1) && c1 !== null) {
      let lo = t0;
      let hi = t1;
      while (hi - lo > 1e-3) {
        const mid = (lo + hi) / 2;
        if (sameCount(countAt(mid), c0)) lo = mid;
        else hi = mid;
      }
      if (hi >= startSec - 1e-9 && hi <= endSec + 1e-9) beats.push(hi);
    }
    t0 = t1;
    c0 = c1;
  }
  return beats;
}
