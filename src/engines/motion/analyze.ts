import { clamp, clamp01, median, quantileSorted } from '@/engines/comparison/math';
import { normalizeFrame } from '@/engines/comparison/normalize';
import { LANDMARK_COUNT, LM_STRIDE, MAJOR_JOINTS } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';
import type {
  KeyPose,
  KeyPoseReason,
  MotionAnalysis,
  MotionLevels,
  MotionOptions,
  MotionSegment,
  MotionTransition,
} from './types';

const JOINTS = MAJOR_JOINTS.length;

const DEFAULT_MIN_VISIBILITY = 0.5;
const DEFAULT_MIN_HOLD_SEC = 0.25;
const DEFAULT_MIN_KEY_POSE_GAP_SEC = 0.4;
const DEFAULT_SNAP_SEC = 0.15;
/** Snap tolerance never exceeds this share of the beat interval, so a pose cannot jump a beat. */
const SNAP_BEAT_SHARE = 0.3;

/** Below this share of usable frames no candidates are returned (status 'insufficient'). */
const MIN_VALID_RATIO = 0.5;
/** Less usable pose than this (seconds) is 'too-short'. */
const MIN_VALID_SEC = 1;
/** A frame needs at least this many measurable major joints to get an intensity. */
const MIN_JOINTS = 4;
/** The robust torso length follows slow changes over this half-window. */
const SCALE_WINDOW_SEC = 1;
/**
 * The intensity has structure (movements and pauses that can be told apart) only when its
 * P10–P90 band is at least this wide in torso lengths per second …
 */
const MIN_BAND = 0.1;
/** … and at least this multiple of the intensity that landmark jitter alone would produce. */
const MIN_BAND_PER_JITTER = 0.6;
/**
 * A sequence without structure counts as standing still when its P90 stays below this (torso
 * lengths per second) or below STILL_PER_JITTER × the jitter level; otherwise it moves steadily.
 */
const STILL_INTENSITY = 0.25;
const STILL_PER_JITTER = 1.5;
/** Low motion = below P10 + this share of the way to P90 … */
const LOW_MOTION_SHARE = 0.3;
/**
 * … but never above this (torso lengths per second) or the still level, whichever is higher: in a
 * dance that never stops, the slowest passages are pauses, not holds.
 */
const HOLD_CEILING = 0.35;
/** A hold this long is as clearly held as it gets. */
const FULL_HOLD_SEC = 0.5;
/** A dip must fall and rise again by this share of the P10–P90 band to be a pause. */
const MIN_DIP_SHARE = 0.3;
/** Mean joint distance (torso lengths, hip-centred) below which two poses are the same pose. */
const SAME_POSE_DISTANCE = 0.12;
/** Mean joint distance at which two poses are fully distinct. */
const DISTINCT_POSE_DISTANCE = 0.5;
/** Direction change: velocities this far before / after the frame are compared (seconds). */
const REVERSAL_SPAN_SEC = 0.1;
/** A joint reverses when the cosine between its displacement before and after is below this. */
const REVERSAL_COSINE = -0.5;
/** Share of the moving joints' displacement that must reverse for a direction-change key pose. */
const MIN_REVERSAL_SHARE = 0.3;
/** Reversing displacements must exceed this many times the jitter displacement … */
const REVERSAL_JITTER_FACTOR = 3;
/** … and this many torso lengths. */
const MIN_REVERSAL_DISPLACEMENT = 0.03;
/** Key poses separated by a gap without pose longer than this are not linked by a transition. */
const MAX_TRANSITION_GAP_SEC = 0.4;

const PRIORITY: Record<KeyPoseReason, number> = { hold: 3, pause: 2, 'direction-change': 1 };

function positionKernel(fps: number): readonly number[] {
  if (fps >= 24) return [1, 4, 6, 4, 1];
  if (fps >= 12) return [1, 2, 1];
  return [1];
}

/** Sum of products of the normalised kernel with itself shifted by `lag` taps. */
function kernelAutocorrelation(kernel: readonly number[], lag: number): number {
  let total = 0;
  for (const w of kernel) total += w;
  let sum = 0;
  for (let i = 0; i + lag < kernel.length; i += 1) sum += (kernel[i]! / total) * (kernel[i + lag]! / total);
  return sum;
}

/** Weighted moving average of frame × stride values over the valid frames; invalid frames stay 0. */
function smoothInTime(
  values: Float64Array,
  valid: Uint8Array,
  n: number,
  stride: number,
  kernel: readonly number[],
): Float64Array {
  const out = new Float64Array(n * stride);
  const reach = (kernel.length - 1) / 2;
  for (let k = 0; k < n; k += 1) {
    if (valid[k] !== 1) continue;
    let total = 0;
    for (let d = -reach; d <= reach; d += 1) {
      const i = k + d;
      if (i < 0 || i >= n || valid[i] !== 1) continue;
      const w = kernel[d + reach]!;
      total += w;
      for (let c = 0; c < stride; c += 1) out[k * stride + c] = out[k * stride + c]! + values[i * stride + c]! * w;
    }
    for (let c = 0; c < stride; c += 1) out[k * stride + c] = out[k * stride + c]! / total;
  }
  return out;
}

/** Median over a centred window of the finite values; NaN stays NaN. */
function medianFilter(values: Float64Array, reach: number): Float64Array {
  const out = new Float64Array(values.length).fill(Number.NaN);
  const window: number[] = [];
  for (let k = 0; k < values.length; k += 1) {
    if (Number.isNaN(values[k]!)) continue;
    window.length = 0;
    for (let i = Math.max(0, k - reach); i <= Math.min(values.length - 1, k + reach); i += 1) {
      if (!Number.isNaN(values[i]!)) window.push(values[i]!);
    }
    out[k] = median(window);
  }
  return out;
}

/** Mean over a centred window of the finite values; NaN stays NaN. */
function meanFilter(values: Float64Array, reach: number): Float64Array {
  const out = new Float64Array(values.length).fill(Number.NaN);
  for (let k = 0; k < values.length; k += 1) {
    if (Number.isNaN(values[k]!)) continue;
    let sum = 0;
    let count = 0;
    for (let i = Math.max(0, k - reach); i <= Math.min(values.length - 1, k + reach); i += 1) {
      if (Number.isNaN(values[i]!)) continue;
      sum += values[i]!;
      count += 1;
    }
    out[k] = sum / count;
  }
  return out;
}

interface LowRun {
  /** First and last frame (inclusive). */
  from: number;
  to: number;
  minValue: number;
}

interface Candidate {
  reason: KeyPoseReason;
  frame: number;
  startSec: number;
  endSec: number;
  /** 0..1 */
  strength: number;
}

/**
 * Describes the motion of one pose sequence: how much the body moves over time, where it holds or
 * pauses (key poses), the moves between key poses (transitions), and a hold / move partition.
 *
 * Intensity: for every usable frame, the visibility-weighted mean speed of the major joints,
 * measured in isotropic image space and divided by a robust torso length, so it reads in torso
 * lengths per second whatever the camera distance. Positions are lightly smoothed before the
 * difference and the result is median- then mean-filtered to keep landmark jitter out.
 *
 * Every threshold is relative to the sequence itself (its 10th / 90th intensity percentiles) and
 * to the landmark jitter measured in it, so a still body with noisy landmarks yields no key poses,
 * and the same choreography filmed closer or further away yields the same result.
 */
export function analyzeMotion(seq: PoseSequence, opts: MotionOptions = {}): MotionAnalysis {
  const minVisibility = opts.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const minHoldSec = Math.max(0, opts.minHoldSec ?? DEFAULT_MIN_HOLD_SEC);
  const minGapSec = Math.max(0, opts.minKeyPoseGapSec ?? DEFAULT_MIN_KEY_POSE_GAP_SEC);
  const maxKeyPoses =
    opts.maxKeyPoses !== undefined && Number.isFinite(opts.maxKeyPoses)
      ? Math.max(0, Math.floor(opts.maxKeyPoses))
      : Number.POSITIVE_INFINITY;

  const n = Math.min(seq.times.length, seq.detected.length, Math.floor(seq.landmarks.length / (LANDMARK_COUNT * LM_STRIDE)));
  const times = Array.from(seq.times.subarray(0, n));
  const result: MotionAnalysis = {
    version: 1,
    status: 'insufficient',
    reason: 'too-short',
    times,
    intensity: new Array<number | null>(n).fill(null),
    keyPoses: [],
    transitions: [],
    segments: [],
    validRatio: 0,
    levels: null,
  };
  if (n < 2) return result;

  // ── Per-frame geometry ────────────────────────────────────────────────────────────────────
  const valid = new Uint8Array(n);
  const torso = new Float64Array(n).fill(Number.NaN);
  /** Isotropic image coordinates of the major joints (whole-body travel kept). */
  const image = new Float64Array(n * JOINTS * 2);
  /** Hip-centred, torso-normalised coordinates: tell poses apart and see limbs reverse. */
  const centred = new Float64Array(n * JOINTS * 2);
  const vis = new Float32Array(n * JOINTS);
  let validCount = 0;
  for (let k = 0; k < n; k += 1) {
    const frame = normalizeFrame(seq, k, { minVisibility });
    if (!frame.valid) continue;
    valid[k] = 1;
    validCount += 1;
    torso[k] = frame.scale;
    for (let c = 0; c < JOINTS; c += 1) {
      const joint = MAJOR_JOINTS[c]!;
      const x = frame.points[joint * 2]!;
      const y = frame.points[joint * 2 + 1]!;
      centred[(k * JOINTS + c) * 2] = x;
      centred[(k * JOINTS + c) * 2 + 1] = y;
      image[(k * JOINTS + c) * 2] = x * frame.scale + frame.cx;
      image[(k * JOINTS + c) * 2 + 1] = y * frame.scale + frame.cy;
      vis[k * JOINTS + c] = frame.vis[joint]!;
    }
  }
  result.validRatio = validCount / n;

  const steps: number[] = [];
  for (let k = 1; k < n; k += 1) {
    const step = times[k]! - times[k - 1]!;
    if (step > 0) steps.push(step);
  }
  const medianStep = median(steps);
  const step = Number.isFinite(medianStep) && medianStep > 0 ? medianStep : seq.sampleFps > 0 ? 1 / seq.sampleFps : 0;
  if (!(step > 0) || validCount * step < MIN_VALID_SEC) {
    result.reason = validCount === 0 ? 'pose-not-visible' : 'too-short';
    return result;
  }
  const fps = 1 / step;

  // Robust unit of length (as in the comparison engine): running median of the torso length.
  const overallTorso = median(torso);
  const unit = new Float64Array(n).fill(Number.NaN);
  const scaleReach = Math.max(1, Math.round(SCALE_WINDOW_SEC * fps));
  const nearby: number[] = [];
  for (let k = 0; k < n; k += 1) {
    if (valid[k] !== 1) continue;
    nearby.length = 0;
    for (let i = Math.max(0, k - scaleReach); i <= Math.min(n - 1, k + scaleReach); i += 1) {
      if (valid[i] === 1) nearby.push(torso[i]!);
    }
    unit[k] = clamp(median(nearby), 0.5 * overallTorso, 2 * overallTorso);
  }

  // Light smoothing of the positions: jitter would otherwise add a large floor to every speed.
  const kernel = positionKernel(fps);
  const stride = JOINTS * 2;
  const smooth = smoothInTime(image, valid, n, stride, kernel);
  const smoothCentred = smoothInTime(centred, valid, n, stride, kernel);
  const trusted = (k: number, c: number): boolean =>
    k >= 0 && k < n && valid[k] === 1 && vis[k * JOINTS + c]! >= minVisibility;

  // ── Intensity ─────────────────────────────────────────────────────────────────────────────
  // Central difference over about ±1/15 s: long enough to keep jitter small, short enough for dance.
  const reach = Math.max(1, Math.round(fps / 15));
  const maxSpan = 3 * reach * step;
  const rawIntensity = new Float64Array(n).fill(Number.NaN);
  for (let k = 0; k < n; k += 1) {
    if (valid[k] !== 1) continue;
    let sum = 0;
    let weight = 0;
    let joints = 0;
    for (let c = 0; c < JOINTS; c += 1) {
      if (!trusted(k, c)) continue;
      const before = trusted(k - reach, c) ? k - reach : k;
      const after = trusted(k + reach, c) ? k + reach : k;
      if (after === before) continue;
      const span = times[after]! - times[before]!;
      if (!(span > 0) || span > maxSpan + 1e-4) continue;
      const a = (before * JOINTS + c) * 2;
      const b = (after * JOINTS + c) * 2;
      const speed = Math.hypot(smooth[b]! - smooth[a]!, smooth[b + 1]! - smooth[a + 1]!) / span / unit[k]!;
      if (!Number.isFinite(speed)) continue;
      const w = Math.min(1, vis[k * JOINTS + c]!, vis[before * JOINTS + c]!, vis[after * JOINTS + c]!);
      sum += w * speed;
      weight += w;
      joints += 1;
    }
    if (joints >= MIN_JOINTS && weight > 0) rawIntensity[k] = sum / weight;
  }
  const medianReach = fps >= 24 ? 2 : 1;
  const meanReach = Math.max(1, Math.round(0.1 * fps));
  const intensity = meanFilter(medianFilter(rawIntensity, medianReach), meanReach);
  for (let k = 0; k < n; k += 1) result.intensity[k] = Number.isNaN(intensity[k]!) ? null : intensity[k]!;

  if (result.validRatio < MIN_VALID_RATIO) {
    result.reason = 'pose-not-visible';
    return result;
  }
  const sorted: number[] = [];
  for (let k = 0; k < n; k += 1) {
    if (!Number.isNaN(intensity[k]!)) sorted.push(intensity[k]!);
  }
  if (sorted.length * step < MIN_VALID_SEC) {
    result.reason = 'too-short';
    return result;
  }
  sorted.sort((x, y) => x - y);
  const low = quantileSorted(sorted, 0.1);
  const high = quantileSorted(sorted, 0.9);
  const band = high - low;

  // ── How much of the intensity is landmark jitter? ─────────────────────────────────────────
  // The part of the positions that the smoothing removed measures the jitter (white-noise model:
  // residual² = (1 − 2·k₀ + Σk²)·σ² per axis). From σ follows the intensity a perfectly still
  // body would show: the difference of two smoothed samples has variance 2·(Σk² − R(lag))·σ²,
  // and the mean length of a 2D Gaussian vector is 1.2533 × its per-axis deviation.
  const residualKernel = kernel.length >= 3 ? kernel : ([1, 2, 1] as const);
  const residualReference = kernel.length >= 3 ? smooth : smoothInTime(image, valid, n, stride, residualKernel);
  let residualPower = 0;
  let residualCount = 0;
  for (let k = 0; k < n; k += 1) {
    if (valid[k] !== 1) continue;
    for (let c = 0; c < JOINTS; c += 1) {
      if (!trusted(k, c)) continue;
      const i = (k * JOINTS + c) * 2;
      const dx = (image[i]! - residualReference[i]!) / unit[k]!;
      const dy = (image[i + 1]! - residualReference[i + 1]!) / unit[k]!;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
      residualPower += dx * dx + dy * dy;
      residualCount += 2;
    }
  }
  const centreTap = residualKernel[(residualKernel.length - 1) / 2]! / residualKernel.reduce((x, y) => x + y, 0);
  const residualShare = 1 - 2 * centreTap + kernelAutocorrelation(residualKernel, 0);
  const sigma = residualCount > 0 ? Math.sqrt(residualPower / residualCount / residualShare) : 0;
  const jitterDisplacement = (lag: number): number =>
    1.2533 * sigma * Math.sqrt(Math.max(0, 2 * (kernelAutocorrelation(kernel, 0) - kernelAutocorrelation(kernel, lag))));
  const jitter = jitterDisplacement(2 * reach) / (2 * reach * step);

  const structured = band >= Math.max(MIN_BAND, MIN_BAND_PER_JITTER * jitter);
  const stillLevel = Math.max(STILL_INTENSITY, STILL_PER_JITTER * jitter);
  const character: MotionLevels['character'] = structured ? 'varied' : high < stillLevel ? 'still' : 'steady';
  const holdCeiling = Math.max(HOLD_CEILING, stillLevel);
  const holdThreshold =
    character === 'varied'
      ? Math.min(low + LOW_MOTION_SHARE * band, holdCeiling)
      : character === 'still'
        ? Number.POSITIVE_INFINITY
        : stillLevel;
  result.levels = { low, high, holdThreshold: Number.isFinite(holdThreshold) ? holdThreshold : stillLevel, jitter, character };
  result.status = 'ok';
  delete result.reason;

  // ── Holds and moves ───────────────────────────────────────────────────────────────────────
  const runs = lowRuns(intensity, holdThreshold);
  const isHold = (run: LowRun): boolean => times[run.to]! - times[run.from]! + step >= minHoldSec - 1e-9;
  const holds = runs.filter(isHold);
  result.segments = buildSegments(intensity, times, holds);
  // Standing still the whole time: one long hold, but no key pose worth practising.
  if (character === 'still') return result;

  // ── Key-pose candidates ───────────────────────────────────────────────────────────────────
  const candidates: Candidate[] = [];
  for (const run of holds) {
    // The stillest moment: the middle of the frames within a tenth of the threshold of the minimum.
    const tolerance = 0.1 * holdThreshold;
    const stillest: number[] = [];
    for (let k = run.from; k <= run.to; k += 1) {
      if (intensity[k]! <= run.minValue + tolerance) stillest.push(k);
    }
    const frame = stillest[Math.floor((stillest.length - 1) / 2)] ?? run.from;
    const duration = times[run.to]! - times[run.from]! + step;
    const depth = clamp01(1 - run.minValue / holdThreshold);
    candidates.push({
      reason: 'hold',
      frame,
      startSec: times[run.from]!,
      endSec: times[run.to]!,
      strength: 0.5 * depth + 0.5 * clamp01(duration / FULL_HOLD_SEC),
    });
  }
  if (character === 'varied') {
    for (const dip of findDips(intensity, MIN_DIP_SHARE * band)) {
      if (holds.some((run) => dip.frame >= run.from && dip.frame <= run.to)) continue;
      candidates.push({
        reason: 'pause',
        frame: dip.frame,
        startSec: times[dip.frame]!,
        endSec: times[dip.frame]!,
        strength: clamp01(dip.prominence / Math.max(band, 1e-9)),
      });
    }
  }
  const reversalReach = Math.max(1, Math.round(REVERSAL_SPAN_SEC * fps));
  const floor = Math.max(REVERSAL_JITTER_FACTOR * jitterDisplacement(reversalReach), MIN_REVERSAL_DISPLACEMENT);
  for (const reversal of findReversals(smoothCentred, intensity, trusted, n, reversalReach, floor, holdThreshold)) {
    candidates.push({
      reason: 'direction-change',
      frame: reversal.frame,
      startSec: times[reversal.frame]!,
      endSec: times[reversal.frame]!,
      strength: reversal.share,
    });
  }

  // ── Selection: strongest kind first, no two closer than the minimum gap ───────────────────
  const order = [...candidates].sort(
    (x, y) => PRIORITY[y.reason] - PRIORITY[x.reason] || y.strength - x.strength || x.frame - y.frame,
  );
  const accepted: Candidate[] = [];
  for (const c of order) {
    const tooClose = accepted.some((a) => {
      const gap = Math.max(a.startSec - c.endSec, c.startSec - a.endSec, 0);
      return gap < minGapSec;
    });
    if (!tooClose) accepted.push(c);
  }
  accepted.sort((x, y) => x.frame - y.frame);

  const poseDistance = (a: number, b: number): number => {
    let sum = 0;
    let count = 0;
    for (let c = 0; c < JOINTS; c += 1) {
      if (!trusted(a, c) || !trusted(b, c)) continue;
      const i = (a * JOINTS + c) * 2;
      const j = (b * JOINTS + c) * 2;
      sum += Math.hypot(smoothCentred[i]! - smoothCentred[j]!, smoothCentred[i + 1]! - smoothCentred[j + 1]!);
      count += 1;
    }
    return count > 0 ? sum / count : Number.NaN;
  };
  let keyPoses: Array<KeyPose & { frame: number }> = [];
  let previous: Candidate | null = null;
  for (const c of accepted) {
    let distinctness = 1;
    if (previous) {
      const distance = poseDistance(previous.frame, c.frame);
      if (Number.isNaN(distance)) distinctness = 0.5;
      else {
        // A brief dip or turn back into the very pose just shown is not a new key pose. A hold
        // is: the dancer deliberately stays there again.
        if (distance < SAME_POSE_DISTANCE && c.reason !== 'hold') continue;
        distinctness = clamp01(distance / DISTINCT_POSE_DISTANCE);
      }
    }
    keyPoses.push({
      frame: c.frame,
      timeSec: times[c.frame]!,
      detectedSec: times[c.frame]!,
      score: clamp01(0.6 * c.strength + 0.4 * distinctness),
      reason: c.reason,
      startSec: c.startSec,
      endSec: c.endSec,
      beatIndex: null,
    });
    previous = c;
  }
  if (keyPoses.length > maxKeyPoses) {
    keyPoses = [...keyPoses]
      .sort((x, y) => y.score - x.score || x.timeSec - y.timeSec)
      .slice(0, maxKeyPoses)
      .sort((x, y) => x.frame - y.frame);
  }

  if (opts.beatTimesSec && opts.beatTimesSec.length > 0) {
    keyPoses = snapToBeats(keyPoses, opts.beatTimesSec, opts.snapToleranceSec);
  }

  result.transitions = buildTransitions(keyPoses, intensity, times);
  result.keyPoses = keyPoses.map(({ frame: _frame, ...pose }) => pose);
  return result;
}

/** Maximal stretches of consecutive usable frames whose intensity is below `threshold`. */
function lowRuns(intensity: Float64Array, threshold: number): LowRun[] {
  const n = intensity.length;
  const runs: LowRun[] = [];
  for (let k = 0; k < n; ) {
    const value = intensity[k]!;
    if (Number.isNaN(value) || !(value < threshold)) {
      k += 1;
      continue;
    }
    let to = k;
    let minValue = value;
    while (to + 1 < n && !Number.isNaN(intensity[to + 1]!) && intensity[to + 1]! < threshold) {
      to += 1;
      minValue = Math.min(minValue, intensity[to]!);
    }
    runs.push({ from: k, to, minValue });
    k = to + 1;
  }
  return runs;
}

/** Hold / move partition of every usable stretch. */
function buildSegments(intensity: Float64Array, times: readonly number[], holds: readonly LowRun[]): MotionSegment[] {
  const n = intensity.length;
  const segments: MotionSegment[] = [];
  const mean = (from: number, to: number): number => {
    let sum = 0;
    let count = 0;
    for (let k = from; k <= to; k += 1) {
      if (Number.isNaN(intensity[k]!)) continue;
      sum += intensity[k]!;
      count += 1;
    }
    return count > 0 ? sum / count : Number.NaN;
  };
  const push = (kind: MotionSegment['kind'], from: number, to: number): void => {
    if (times[to]! <= times[from]!) return;
    segments.push({ kind, startSec: times[from]!, endSec: times[to]!, meanIntensity: mean(from, to) });
  };
  let h = 0;
  for (let k = 0; k < n; ) {
    if (Number.isNaN(intensity[k]!)) {
      k += 1;
      continue;
    }
    let end = k;
    while (end + 1 < n && !Number.isNaN(intensity[end + 1]!)) end += 1;
    // Holds are maximal runs of usable frames, so each lies inside exactly one stretch.
    let cursor = k;
    while (h < holds.length && holds[h]!.from <= end) {
      const hold = holds[h]!;
      if (hold.from > cursor) push('move', cursor, hold.from);
      push('hold', hold.from, hold.to);
      cursor = hold.to;
      h += 1;
    }
    if (cursor < end) push('move', cursor, end);
    k = end + 1;
  }
  return segments;
}

/**
 * Clear dips of the intensity: minima with a fall of at least `minSwing` before them and a rise
 * of at least `minSwing` after them inside the same usable stretch (a zig-zag extremum tracker,
 * so small ripples do not count). Reported at the middle of the frames near the minimum.
 */
function findDips(intensity: Float64Array, minSwing: number): Array<{ frame: number; prominence: number }> {
  const n = intensity.length;
  const dips: Array<{ frame: number; prominence: number }> = [];
  if (!(minSwing > 0)) return dips;
  for (let k = 0; k < n; ) {
    if (Number.isNaN(intensity[k]!)) {
      k += 1;
      continue;
    }
    let end = k;
    while (end + 1 < n && !Number.isNaN(intensity[end + 1]!)) end += 1;

    const pivots: Array<{ frame: number; kind: 'min' | 'max' }> = [];
    let trend = 0;
    let high = k;
    let low = k;
    for (let i = k + 1; i <= end; i += 1) {
      const v = intensity[i]!;
      if (trend === 0) {
        if (v > intensity[high]!) high = i;
        if (v < intensity[low]!) low = i;
        if (intensity[high]! - intensity[low]! >= minSwing) {
          if (high > low) {
            pivots.push({ frame: low, kind: 'min' });
            trend = 1;
          } else {
            pivots.push({ frame: high, kind: 'max' });
            trend = -1;
          }
        }
      } else if (trend === 1) {
        if (v > intensity[high]!) high = i;
        else if (intensity[high]! - v >= minSwing) {
          pivots.push({ frame: high, kind: 'max' });
          trend = -1;
          low = i;
        }
      } else if (v < intensity[low]!) {
        low = i;
      } else if (v - intensity[low]! >= minSwing) {
        pivots.push({ frame: low, kind: 'min' });
        trend = 1;
        high = i;
      }
    }
    if (trend === 1) pivots.push({ frame: high, kind: 'max' });

    for (let p = 1; p + 1 < pivots.length; p += 1) {
      const pivot = pivots[p]!;
      const before = pivots[p - 1]!;
      const after = pivots[p + 1]!;
      if (pivot.kind !== 'min' || before.kind !== 'max' || after.kind !== 'max') continue;
      const value = intensity[pivot.frame]!;
      const prominence = Math.min(intensity[before.frame]!, intensity[after.frame]!) - value;
      const near: number[] = [];
      for (let i = before.frame; i <= after.frame; i += 1) {
        if (intensity[i]! <= value + 0.1 * minSwing) near.push(i);
      }
      dips.push({ frame: near[Math.floor((near.length - 1) / 2)] ?? pivot.frame, prominence });
    }
    k = end + 1;
  }
  return dips;
}

/**
 * Frames where the limbs that carry most of the motion reverse direction while the body as a
 * whole keeps moving. Per joint, the hip-centred displacement over `reach` frames before and after
 * is compared; a joint reverses when the cosine is below {@link REVERSAL_COSINE} and both
 * displacements exceed `floor`. The share of displacement that reverses must be a local maximum
 * of at least {@link MIN_REVERSAL_SHARE}.
 */
function findReversals(
  positions: Float64Array,
  intensity: Float64Array,
  trusted: (k: number, c: number) => boolean,
  n: number,
  reach: number,
  floor: number,
  holdThreshold: number,
): Array<{ frame: number; share: number }> {
  const share = new Float64Array(n);
  for (let k = reach; k + reach < n; k += 1) {
    if (Number.isNaN(intensity[k]!) || !(intensity[k]! >= holdThreshold)) continue;
    let total = 0;
    let reversed = 0;
    for (let c = 0; c < JOINTS; c += 1) {
      if (!trusted(k - reach, c) || !trusted(k, c) || !trusted(k + reach, c)) continue;
      const a = ((k - reach) * JOINTS + c) * 2;
      const m = (k * JOINTS + c) * 2;
      const b = ((k + reach) * JOINTS + c) * 2;
      const bx = positions[m]! - positions[a]!;
      const by = positions[m + 1]! - positions[a + 1]!;
      const ax = positions[b]! - positions[m]!;
      const ay = positions[b + 1]! - positions[m + 1]!;
      const lb = Math.hypot(bx, by);
      const la = Math.hypot(ax, ay);
      // Joints that only jitter in place neither move nor dilute the share of those that do.
      if (Math.max(lb, la) < floor) continue;
      total += (lb + la) / 2;
      if (Math.min(lb, la) < floor) continue;
      if (bx * ax + by * ay < REVERSAL_COSINE * lb * la) reversed += Math.min(lb, la);
    }
    if (total > 0) share[k] = reversed / total;
  }
  const out: Array<{ frame: number; share: number }> = [];
  for (let k = 1; k + 1 < n; ) {
    const v = share[k]!;
    if (v < MIN_REVERSAL_SHARE || v < share[k - 1]!) {
      k += 1;
      continue;
    }
    // Plateau of equal values: report its middle, and only if it is a local maximum.
    let end = k;
    while (end + 1 < n && share[end + 1] === v) end += 1;
    if (end + 1 >= n || share[end + 1]! < v) out.push({ frame: Math.floor((k + end) / 2), share: v });
    k = end + 1;
  }
  return out;
}

/** Moves each key pose onto a nearby beat (holds: the beat closest to where the hold starts). */
function snapToBeats<T extends KeyPose>(
  keyPoses: readonly T[],
  beatTimesSec: readonly number[],
  toleranceSec: number | undefined,
): T[] {
  const beats = beatTimesSec
    .map((t, index) => ({ t, index }))
    .filter((b) => Number.isFinite(b.t))
    .sort((x, y) => x.t - y.t || x.index - y.index);
  if (beats.length === 0) return [...keyPoses];
  const intervals: number[] = [];
  for (let i = 1; i < beats.length; i += 1) {
    const d = beats[i]!.t - beats[i - 1]!.t;
    if (d > 0) intervals.push(d);
  }
  const beat = median(intervals);
  const automatic = Number.isFinite(beat) ? Math.min(DEFAULT_SNAP_SEC, SNAP_BEAT_SHARE * beat) : DEFAULT_SNAP_SEC;
  const tolerance =
    toleranceSec !== undefined && Number.isFinite(toleranceSec) && toleranceSec >= 0 ? toleranceSec : automatic;

  const snapped: T[] = keyPoses.map((pose) => {
    const anchor = pose.reason === 'hold' ? pose.startSec : pose.detectedSec;
    const latest = pose.reason === 'hold' ? Math.max(pose.endSec, anchor + tolerance) : anchor + tolerance;
    let best: { t: number; index: number } | null = null;
    for (const b of beats) {
      if (b.t < anchor - tolerance || b.t > latest) continue;
      if (!best || Math.abs(b.t - anchor) < Math.abs(best.t - anchor)) best = b;
    }
    return best ? { ...pose, timeSec: best.t, beatIndex: best.index } : { ...pose };
  });
  // Two poses on one beat: the higher score keeps it, the other stays where it was found.
  const byBeat = new Map<number, T>();
  for (const pose of snapped) {
    if (pose.beatIndex === null) continue;
    const holder = byBeat.get(pose.beatIndex);
    if (!holder || pose.score > holder.score) byBeat.set(pose.beatIndex, pose);
  }
  return snapped
    .map((pose) =>
      pose.beatIndex !== null && byBeat.get(pose.beatIndex) !== pose
        ? { ...pose, timeSec: pose.detectedSec, beatIndex: null }
        : pose,
    )
    .sort((x, y) => x.timeSec - y.timeSec || x.detectedSec - y.detectedSec);
}

/** The moves between consecutive key poses that are not separated by a gap without pose. */
function buildTransitions(
  keyPoses: ReadonlyArray<KeyPose & { frame: number }>,
  intensity: Float64Array,
  times: readonly number[],
): MotionTransition[] {
  const transitions: MotionTransition[] = [];
  for (let i = 0; i + 1 < keyPoses.length; i += 1) {
    const from = keyPoses[i]!;
    const to = keyPoses[i + 1]!;
    const startSec = from.reason === 'hold' ? from.endSec : from.detectedSec;
    const endSec = to.reason === 'hold' ? to.startSec : to.detectedSec;
    if (!(endSec > startSec)) continue;
    let gapStart = -1;
    let broken = false;
    for (let k = Math.min(from.frame, to.frame); k <= Math.max(from.frame, to.frame); k += 1) {
      if (Number.isNaN(intensity[k]!)) {
        if (gapStart < 0) gapStart = k;
        if (times[k]! - times[gapStart]! > MAX_TRANSITION_GAP_SEC) {
          broken = true;
          break;
        }
      } else gapStart = -1;
    }
    if (!broken) transitions.push({ startSec, endSec, fromKeyPose: i, toKeyPose: i + 1 });
  }
  return transitions;
}
