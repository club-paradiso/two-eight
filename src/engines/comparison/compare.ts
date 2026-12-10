import { frameCount } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';
import { dtw } from './dtw';
import { RAD_TO_DEG, clamp01, quantileSorted, wrapPi } from './math';
import { DEFAULT_MIN_VISIBILITY } from './normalize';
import { prepareAtTimes, prepareSequence } from './prepare';
import type { PreparedSequence } from './prepare';
import { BODY_PARTS, JOINT_ANGLES, LIMB_PARTS, SEGMENTS, SEGMENT_COUNT } from './segments';
import { beatsFromCounter, buildWindows, chooseResampleFps, MIN_LAG_CONFIDENCE, searchLag } from './timing';
import type {
  BodyPart,
  CompareOptions,
  ComparisonResult,
  CountLabel,
  CountLabeller,
  FeedbackItem,
  InsufficientReason,
  JointName,
  PartScore,
  ReviewRange,
  TimingWindow,
} from './types';

/** Bump when the same input would produce different numbers. */
export const COMPARISON_METHOD_VERSION = 'pose-compare/1';

const DEFAULT_MAX_LAG_SEC = 0.6;
const DEFAULT_MIN_VALID_RATIO = 0.5;
const DEFAULT_MIN_FEEDBACK_CONFIDENCE = 0.5;
/** Shorter ranges are refused ('too-short'): less than a second holds too little motion for timing. */
export const MIN_RANGE_SEC = 1;

/**
 * Similarity mapping, the same everywhere a similarity is reported:
 *   similarity = 1 − (confidence-weighted mean angular error) / 90°, clamped to 0..1.
 * Identical directions → 1. A mean error of 90° (what two unrelated directions give on average)
 * or more → 0. Linear in between, so every 9° of mean error costs 0.1.
 */
export const ZERO_SIMILARITY_DEG = 90;

/**
 * Half-width of the DTW band used for the shape score.
 * DTW does NOT decide timing: timing is measured first, by cross-correlating the UN-WARPED motion
 * signals, and reported on its own. For shape, the user is read along the MEASURED timing (the
 * global lag plus confident per-window lags, interpolated between window centres), so a late
 * passage is not also counted as a wrong pose. The DTW warp may then move a frame by at most this
 * much on top, to absorb jitter. It is kept narrow on purpose: a wide band lets a wrong pose in a
 * fast passage hide by pairing with a different moment of the reference.
 */
const DTW_BAND_SEC = 0.1;
/**
 * Extra DTW cost per off-diagonal step, in the pair-cost unit (fraction of 180°): 0.05 ≈ 9°. With
 * it, the warp leaves the measured alignment only when that removes clearly more error than a
 * shift explains. Chosen on the synthetic tests: without it a 40° arm error in a fast passage was
 * reported as 34° and split in two; with it the full 40° is found, while a ±0.1 s timing wobble
 * still costs < 0.03 similarity.
 */
const DTW_STEP_PENALTY = 0.05;
/** Per-window lags below this confidence do not steer the shape alignment. */
const LOCAL_LAG_MIN_CONFIDENCE = 0.5;
/** DTW cost (as a fraction of 180°) for a frame pair with nothing measurable in common. */
const UNKNOWN_PAIR_COST = 0.25;

/** A part measurable in a smaller share of the range than this gets no score. */
const PART_MIN_VALID_RATIO = 0.4;

/**
 * Camera-angle check. Per frame, (shoulder width + hip width) / torso length is a 2D proportion
 * that natural differences between people move by maybe ±20 %, but turning side-on or filming
 * from far above / below changes a lot. When the two differ by more than this factor (≈ a 50°+
 * difference in body yaw or camera pitch), limb directions are no longer comparable: a horizontal
 * squeeze by 0.6 alone bends 2D directions by up to 15°.
 */
const CAMERA_PROPORTION_MAX_FACTOR = 1.6;
/** Both side-on (narrow) is a like-for-like view; only judge when one body is open to the camera. */
const CAMERA_OPEN_WIDTH_RATIO = 0.6;
/** Refuse when more than this share of the compared frames is mismatched. */
const CAMERA_MISMATCH_SHARE = 0.5;

const TIMING_FEEDBACK_MIN_LAG_SEC = 0.12;
const SHAPE_FEEDBACK_MIN_DEG = 25;
const SHAPE_FEEDBACK_MIN_SEC = 0.4;
const SHAPE_FEEDBACK_MAX_GAP_SEC = 0.15;
/** "higher" / "lower" needs this share of the frames to agree … */
const DIRECTION_AGREEMENT = 0.75;
/** … and a mean vertical difference of the unit direction of at least this (≈ 6° near horizontal). */
const DIRECTION_MIN_SHIFT = 0.1;
const RANGE_RATIO_LOW = 0.7;
const RANGE_RATIO_HIGH = 1.4;
/** The reference must move a joint through at least this much before its range is judged. */
const RANGE_MIN_REFERENCE_DEG = 25;
/** …and the two ranges must differ by at least this much, so jitter alone cannot trip a ratio. */
const RANGE_MIN_DIFFERENCE_DEG = 12;
const RANGE_MIN_FRAME_SHARE = 0.6;
/** …and by this many standard deviations of the estimated joint-angle jitter (both sides added). */
const RANGE_NOISE_SIGMAS = 3;
/** A range finding is dropped when shape findings on the same part cover this share of it. */
const RANGE_SHAPE_OVERLAP_SHARE = 1 / 3;

const CURVE_STEP_SEC = 0.25;
const MAX_FEEDBACK_ITEMS = 8;
const REVIEW_MERGE_GAP_SEC = 0.25;

function describeMethod(maxLagSec: number, bandSec: number, fps: number): string {
  return (
    `Both pose sequences are resampled to ${fps} fps on the reference time axis (user read at ref time + offset); ` +
    `a frame counts only when a real detection is within one source frame. Each frame is put in isotropic image ` +
    `units, centred on the hips and scaled by a running-median torso length. ` +
    `TIMING: normalised cross-correlation of per-joint speed envelopes and velocity vectors of the 12 major joints ` +
    `(hip-centred, un-warped), searched within ±${maxLagSec} s with a parabolic sub-frame peak, for the whole range ` +
    `and per window of 4 beats (or 2 s); confidence from peak height, prominence and rival peaks. ` +
    `SHAPE: the user is read along the measured timing (global lag plus confident per-window lags, interpolated), ` +
    `then DTW (±${bandSec.toFixed(2)} s Sakoe-Chiba band, ${DTW_STEP_PENALTY} × 180° penalty per off-diagonal step) ` +
    `pairs frames to absorb small wobbles; ` +
    `compared features are 2D directions of upper arms, forearms, thighs, shins (weight 1) and shoulder line, hip ` +
    `line, spine (weight 0.5), each weighted by landmark visibility and projected length (foreshortened limbs count ` +
    `less). similarity = 1 − mean angular error / ${ZERO_SIMILARITY_DEG}°. A part is scored only when measurable in ` +
    `${PART_MIN_VALID_RATIO * 100}% of the range. Feedback: segment direction off by ≥ ${SHAPE_FEEDBACK_MIN_DEG}° for ` +
    `≥ ${SHAPE_FEEDBACK_MIN_SEC} s; lag ≥ ${TIMING_FEEDBACK_MIN_LAG_SEC} s in a window; joint angle range ratio ` +
    `outside ${RANGE_RATIO_LOW}–${RANGE_RATIO_HIGH} beyond the measured jitter. 2D monocular estimates only.`
  );
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function similarityFromError(meanErrorDeg: number): number {
  return clamp01(1 - meanErrorDeg / ZERO_SIMILARITY_DEG);
}

function emptyParts(): Record<BodyPart, PartScore> {
  const parts = {} as Record<BodyPart, PartScore>;
  for (const part of BODY_PARTS) parts[part] = { similarity: null, confidence: 0 };
  return parts;
}

function safeLabel(countAt: CountLabeller | undefined, timeSec: number): CountLabel | null {
  if (!countAt) return null;
  const label = countAt(timeSec);
  if (!label || !Number.isFinite(label.count) || !Number.isFinite(label.phrase)) return null;
  return { count: label.count, phrase: label.phrase };
}

interface Coverage {
  validFrameRatio: number;
  refValidRatio: number;
  userValidRatio: number;
}

const NO_COVERAGE: Coverage = { validFrameRatio: 0, refValidRatio: 0, userValidRatio: 0 };

/**
 * Compares a user's recording against a reference over a range of the reference.
 *
 * Pipeline (deterministic; nothing is invented):
 *  1. Both sequences are resampled to one rate on the reference time axis (user read at
 *     refTime + offsetSec, mirrored when required). A frame only counts as usable when a real
 *     detection sits next to it and both shoulders and hips are trusted.
 *  2. Each frame is normalised (isotropic, hip-centred, robust torso length) and reduced to limb
 *     directions with confidence weights, plus per-joint velocities.
 *  3. TIMING: cross-correlation of the un-warped motion signals, for the whole range and per count
 *     window. Reported as lag + confidence, or null.
 *  4. SHAPE: the global lag (only) is removed, a narrow-band DTW absorbs jitter, and limb
 *     directions are compared (see {@link ZERO_SIMILARITY_DEG}).
 *  5. Anything not backed by enough trusted frames is suppressed: `status: 'insufficient'` with a
 *     reason and null scores, or a null score for a single body part.
 */
export function comparePoses(reference: PoseSequence, user: PoseSequence, options: CompareOptions): ComparisonResult {
  const minVisibility = clamp01(finiteOr(options.minVisibility, DEFAULT_MIN_VISIBILITY));
  const minValidRatio = clamp01(finiteOr(options.minValidRatio, DEFAULT_MIN_VALID_RATIO));
  const minTimingConfidence = clamp01(finiteOr(options.minTimingConfidence, MIN_LAG_CONFIDENCE));
  const minFeedbackConfidence = clamp01(finiteOr(options.minFeedbackConfidence, DEFAULT_MIN_FEEDBACK_CONFIDENCE));
  const requestedLag = finiteOr(options.maxLagSec, DEFAULT_MAX_LAG_SEC);
  const maxLagSec = requestedLag >= 0 ? requestedLag : DEFAULT_MAX_LAG_SEC;
  const offsetSec = options.offsetSec ?? 0;
  const { refStartSec, refEndSec, countAt } = options;
  // Mirror the user when they danced the mirror image, XOR when exactly one of the two videos is a
  // flipped picture of its scene. Two flips cancel.
  const mirrorUser = (options.userMirrored === true) !== (reference.mirrored !== user.mirrored);

  const fps = chooseResampleFps(reference, user);
  const resolutionSec = 1 / fps;
  const bandFrames = Math.max(1, Math.floor(DTW_BAND_SEC * fps + 1e-9));
  const method: ComparisonResult['method'] = {
    version: COMPARISON_METHOD_VERSION,
    description: describeMethod(maxLagSec, bandFrames / fps, fps),
    resampleFps: fps,
    dtwBandSec: bandFrames / fps,
    framesCompared: 0,
    mirroredUser: mirrorUser,
  };

  const insufficient = (reason: InsufficientReason, coverage: Coverage = NO_COVERAGE): ComparisonResult => ({
    status: 'insufficient',
    reason,
    ...coverage,
    timing: { globalLagSec: null, confidence: 0, windows: [], resolutionSec },
    shape: { overall: null, upperBody: null, lowerBody: null, confidence: 0, parts: emptyParts() },
    curve: [],
    feedback: [],
    review: [],
    method,
  });

  const duration = refEndSec - refStartSec;
  if (!Number.isFinite(refStartSec) || !Number.isFinite(refEndSec) || !(duration >= MIN_RANGE_SEC - 1e-9)) {
    return insufficient('too-short');
  }
  if (frameCount(reference) === 0) return insufficient('reference-unavailable');
  if (frameCount(user) === 0 || !Number.isFinite(offsetSec)) return insufficient('pose-not-visible');

  // Frame grid: n frames inside the range, plus padding so the user can be read at shifted times.
  const n = Math.floor(duration * fps + 1e-6) + 1;
  const maxLagFrames = Math.ceil(maxLagSec * fps - 1e-9);
  const pad = maxLagFrames + 2;
  const count = n + 2 * pad;
  const gridStart = refStartSec - pad / fps;
  const ref = prepareSequence(reference, gridStart, count, fps, { mirror: false, minVisibility });
  const userOptions = { mirror: mirrorUser, minVisibility };
  const userAsRecorded = prepareSequence(user, gridStart + offsetSec, count, fps, userOptions);

  // ── Timing, from the un-warped signals ────────────────────────────────────────────────────
  const globalLag = searchLag(ref, userAsRecorded, pad, pad + n, maxLagFrames, fps, minTimingConfidence);
  const beats = options.beatTimesSec ?? (countAt ? beatsFromCounter(countAt, refStartSec, refEndSec) : undefined);
  const windowRanges = buildWindows(refStartSec, refEndSec, beats).map((w) => {
    const from = Math.min(n - 1, Math.max(0, Math.round((w.startSec - refStartSec) * fps)));
    const to = Math.min(n, Math.max(from + 1, Math.round((w.endSec - refStartSec) * fps) + 1));
    return { ...w, from, to };
  });
  const timingWindows: TimingWindow[] = windowRanges.map((w) => {
    const local = searchLag(ref, userAsRecorded, pad + w.from, pad + w.to, maxLagFrames, fps, minTimingConfidence);
    return { startSec: w.startSec, endSec: w.endSec, lagSec: local.lagSec, confidence: local.confidence };
  });

  // ── Shape alignment: follow the measured timing ───────────────────────────────────────────
  const lagAt = localLagCurve(globalLag.lagSec, timingWindows);
  const userTimes = new Float64Array(count);
  for (let k = 0; k < count; k += 1) {
    const refTime = gridStart + k / fps;
    userTimes[k] = refTime + offsetSec + lagAt(refTime);
    // Never read the user backwards or nearly frozen, whatever the window lags say.
    if (k > 0) userTimes[k] = Math.max(userTimes[k]!, userTimes[k - 1]! + 0.5 / fps);
  }
  const userAligned = prepareAtTimes(user, userTimes, fps, userOptions);

  let refDetected = 0;
  let refValid = 0;
  let userValid = 0;
  let bothValid = 0;
  for (let a = 0; a < n; a += 1) {
    const k = pad + a;
    refDetected += ref.detected[k]!;
    refValid += ref.valid[k]!;
    userValid += userAligned.valid[k]!;
    if (ref.valid[k] === 1 && userAligned.valid[k] === 1) bothValid += 1;
  }
  const coverage: Coverage = {
    validFrameRatio: bothValid / n,
    refValidRatio: refValid / n,
    userValidRatio: userValid / n,
  };
  if (refDetected === 0) return insufficient('reference-unavailable', coverage);
  if (coverage.validFrameRatio < minValidRatio || bothValid === 0) {
    if (coverage.refValidRatio < minValidRatio || refValid === 0) return insufficient('reference-unavailable', coverage);
    if (coverage.userValidRatio < minValidRatio || userValid === 0) return insufficient('pose-not-visible', coverage);
    return insufficient('low-confidence', coverage);
  }
  if (cameraMismatchShare(ref, userAligned, pad, n) > CAMERA_MISMATCH_SHARE) {
    return insufficient('camera-angle-mismatch', coverage);
  }

  // ── Shape ─────────────────────────────────────────────────────────────────────────────────
  const pairCost = (a: number, b: number): number => {
    const r = (pad + a) * SEGMENT_COUNT;
    const u = (pad + b) * SEGMENT_COUNT;
    let sum = 0;
    let weight = 0;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const w = Math.min(ref.segWeight[r + s]!, userAligned.segWeight[u + s]!) * SEGMENTS[s]!.weight;
      if (w <= 0) continue;
      sum += w * Math.abs(wrapPi(ref.segAngle[r + s]! - userAligned.segAngle[u + s]!));
      weight += w;
    }
    return weight > 0 ? sum / weight / Math.PI : UNKNOWN_PAIR_COST;
  };
  const { path } = dtw(n, n, pairCost, bandFrames, { stepPenalty: DTW_STEP_PENALTY });

  // Per reference frame and segment: confidence-weighted mean error over the user frames it was
  // matched with (usually one), and the mean confidence weight.
  const errorSum = new Float64Array(n * SEGMENT_COUNT);
  const weightSum = new Float64Array(n * SEGMENT_COUNT);
  const matches = new Uint16Array(n);
  for (const [a, b] of path) {
    matches[a] = matches[a]! + 1;
    const r = (pad + a) * SEGMENT_COUNT;
    const u = (pad + b) * SEGMENT_COUNT;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const w = Math.min(ref.segWeight[r + s]!, userAligned.segWeight[u + s]!);
      if (w <= 0) continue;
      const diff = Math.abs(wrapPi(ref.segAngle[r + s]! - userAligned.segAngle[u + s]!)) * RAD_TO_DEG;
      errorSum[a * SEGMENT_COUNT + s] = errorSum[a * SEGMENT_COUNT + s]! + w * diff;
      weightSum[a * SEGMENT_COUNT + s] = weightSum[a * SEGMENT_COUNT + s]! + w;
    }
  }
  /** Degrees, NaN where the segment was not measurable for that reference frame. */
  const error = new Float64Array(n * SEGMENT_COUNT).fill(Number.NaN);
  const weight = new Float64Array(n * SEGMENT_COUNT);
  let framesCompared = 0;
  for (let a = 0; a < n; a += 1) {
    let any = false;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const i = a * SEGMENT_COUNT + s;
      if (weightSum[i]! <= 0) continue;
      error[i] = errorSum[i]! / weightSum[i]!;
      weight[i] = weightSum[i]! / Math.max(1, matches[a]!);
      any = true;
    }
    if (any) framesCompared += 1;
  }
  method.framesCompared = framesCompared;

  const segmentError = new Float64Array(SEGMENT_COUNT);
  const segmentWeight = new Float64Array(SEGMENT_COUNT);
  const segmentFrames = new Int32Array(SEGMENT_COUNT);
  for (let a = 0; a < n; a += 1) {
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const i = a * SEGMENT_COUNT + s;
      if (weight[i]! <= 0) continue;
      segmentError[s] = segmentError[s]! + weight[i]! * error[i]!;
      segmentWeight[s] = segmentWeight[s]! + weight[i]!;
      segmentFrames[s] = segmentFrames[s]! + 1;
    }
  }

  const parts = emptyParts();
  const scoredParts = new Set<BodyPart>();
  for (const part of BODY_PARTS) {
    let frames = 0;
    let segments = 0;
    let sum = 0;
    let total = 0;
    let nominal = 0;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const def = SEGMENTS[s]!;
      if (def.part !== part) continue;
      segments += 1;
      frames += segmentFrames[s]!;
      sum += def.weight * segmentError[s]!;
      total += def.weight * segmentWeight[s]!;
      nominal += def.weight * n;
    }
    const validRatio = segments > 0 ? frames / (n * segments) : 0;
    const scored = validRatio >= PART_MIN_VALID_RATIO && total > 0;
    parts[part] = {
      similarity: scored ? similarityFromError(sum / total) : null,
      confidence: nominal > 0 ? clamp01(total / nominal) : 0,
    };
    if (scored) scoredParts.add(part);
  }

  if (!LIMB_PARTS.some((part) => scoredParts.has(part))) {
    // Only the torso (or nothing) could be compared. A dance score from shoulder and hip tilt
    // alone would not be supported by the data.
    const userLimbs = limbVisibleShare(userAligned, pad, n);
    const refLimbs = limbVisibleShare(ref, pad, n);
    if (refLimbs < PART_MIN_VALID_RATIO) return insufficient('reference-unavailable', coverage);
    if (userLimbs < PART_MIN_VALID_RATIO) return insufficient('pose-not-visible', coverage);
    return insufficient('low-confidence', coverage);
  }

  /** Pooled similarity over the segments accepted by `accept`, within parts that have a score. */
  const pooled = (accept: (s: number) => boolean): number | null => {
    let sum = 0;
    let total = 0;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const def = SEGMENTS[s]!;
      if (!scoredParts.has(def.part) || !accept(s)) continue;
      sum += def.weight * segmentError[s]!;
      total += def.weight * segmentWeight[s]!;
    }
    return total > 0 ? similarityFromError(sum / total) : null;
  };
  const hasArm = scoredParts.has('leftArm') || scoredParts.has('rightArm');
  const hasLeg = scoredParts.has('leftLeg') || scoredParts.has('rightLeg');
  const overall = pooled(() => true);
  const upperBody = hasArm ? pooled((s) => SEGMENTS[s]!.group === 'upper') : null;
  const lowerBody = hasLeg ? pooled((s) => SEGMENTS[s]!.group === 'lower') : null;
  let measuredWeight = 0;
  let nominalWeight = 0;
  for (let s = 0; s < SEGMENT_COUNT; s += 1) {
    measuredWeight += SEGMENTS[s]!.weight * segmentWeight[s]!;
    nominalWeight += SEGMENTS[s]!.weight * n;
  }

  // Heat-strip curve: pooled similarity per quarter second of reference time.
  const bins = Math.max(1, Math.ceil(duration / CURVE_STEP_SEC - 1e-6));
  const binSum = new Float64Array(bins);
  const binWeight = new Float64Array(bins);
  const binNominal = new Float64Array(bins);
  for (let a = 0; a < n; a += 1) {
    const bin = Math.min(bins - 1, Math.floor(a / fps / CURVE_STEP_SEC + 1e-9));
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      const def = SEGMENTS[s]!;
      binNominal[bin] = binNominal[bin]! + def.weight;
      const i = a * SEGMENT_COUNT + s;
      if (!scoredParts.has(def.part) || weight[i]! <= 0) continue;
      binSum[bin] = binSum[bin]! + def.weight * weight[i]! * error[i]!;
      binWeight[bin] = binWeight[bin]! + def.weight * weight[i]!;
    }
  }
  const curve: ComparisonResult['curve'] = [];
  for (let bin = 0; bin < bins; bin += 1) {
    const from = bin * CURVE_STEP_SEC;
    const to = Math.min(duration, from + CURVE_STEP_SEC);
    const measured = binWeight[bin]! > 0;
    curve.push({
      timeSec: refStartSec + (from + to) / 2,
      similarity: measured ? similarityFromError(binSum[bin]! / binWeight[bin]!) : null,
      confidence: measured && binNominal[bin]! > 0 ? clamp01(binWeight[bin]! / binNominal[bin]!) : 0,
    });
  }

  // ── Feedback: only measurements that cross a threshold, each with its numbers ─────────────
  const ctx: FeedbackContext = {
    ref,
    user: userAligned,
    pad,
    n,
    fps,
    path,
    firstMatch: firstMatchIndex(path, n),
    refTimeOfFrame: (a) => Math.min(refEndSec, refStartSec + a / fps),
    userTimeOfFrame: (b) => {
      const k = pad + b;
      if (k < count) return userTimes[k]!;
      return userTimes[count - 1]! + (k - count + 1) / fps;
    },
    countAt,
  };
  const shapeItems = shapeFeedback(ctx, error, weight, scoredParts);
  const allFeedback: FeedbackItem[] = [
    ...timingFeedback(timingWindows, globalLag, {
      refStartSec,
      refEndSec,
      resolutionSec,
      offsetSec,
      countAt,
      minConfidence: minFeedbackConfidence,
    }),
    ...shapeItems,
    ...rangeFeedback(ctx, windowRanges, scoredParts, shapeItems),
  ].filter((f) => f.confidence >= minFeedbackConfidence);
  allFeedback.sort(
    (x, y) =>
      y.severity - x.severity ||
      y.confidence - x.confidence ||
      x.refStartSec - y.refStartSec ||
      x.kind.localeCompare(y.kind) ||
      (x.part ?? '').localeCompare(y.part ?? ''),
  );

  return {
    status: 'ok',
    ...coverage,
    timing: {
      globalLagSec: globalLag.lagSec,
      confidence: globalLag.confidence,
      windows: timingWindows,
      resolutionSec,
    },
    shape: {
      overall,
      upperBody,
      lowerBody,
      confidence: nominalWeight > 0 ? clamp01(measuredWeight / nominalWeight) : 0,
      parts,
    },
    curve,
    feedback: allFeedback.slice(0, MAX_FEEDBACK_ITEMS),
    review: reviewRanges(allFeedback),
    method,
  };
}

/**
 * The lag to read the user with at each reference time: confident per-window lags at the window
 * centres, linearly interpolated, held flat beyond the first / last centre. Without any, the global
 * lag (or 0 when even that is unknown).
 */
function localLagCurve(globalLagSec: number | null, windows: readonly TimingWindow[]): (refTimeSec: number) => number {
  const points = windows
    .filter((w): w is TimingWindow & { lagSec: number } => w.lagSec !== null && w.confidence >= LOCAL_LAG_MIN_CONFIDENCE)
    .map((w) => ({ t: (w.startSec + w.endSec) / 2, lag: w.lagSec }))
    .sort((x, y) => x.t - y.t);
  const fallback = globalLagSec ?? 0;
  if (points.length === 0) return () => fallback;
  return (t: number): number => {
    const first = points[0]!;
    if (t <= first.t) return first.lag;
    for (let i = 1; i < points.length; i += 1) {
      const p = points[i]!;
      if (t <= p.t) {
        const q = points[i - 1]!;
        return p.t > q.t ? q.lag + ((t - q.t) / (p.t - q.t)) * (p.lag - q.lag) : p.lag;
      }
    }
    return points[points.length - 1]!.lag;
  };
}

/** Per reference frame (0…n), the index of its first pair on the DTW path (n → path length). */
function firstMatchIndex(path: ReadonlyArray<readonly [number, number]>, n: number): Int32Array {
  const firstMatch = new Int32Array(n + 1).fill(path.length);
  for (let i = path.length - 1; i >= 0; i -= 1) firstMatch[path[i]![0]] = i;
  return firstMatch;
}

/**
 * Share of frames (valid on both sides) in which the two bodies are seen so differently that a
 * 2D comparison would be unfair: their (shoulder + hip width) / torso length proportions differ by
 * more than {@link CAMERA_PROPORTION_MAX_FACTOR} while at least one of them is open to the camera,
 * or one faces the camera while the other faces away (left/right order of the shoulders).
 */
function cameraMismatchShare(ref: PreparedSequence, user: PreparedSequence, pad: number, n: number): number {
  let frames = 0;
  let mismatched = 0;
  for (let a = 0; a < n; a += 1) {
    const k = pad + a;
    if (ref.valid[k] !== 1 || user.valid[k] !== 1) continue;
    const wr = ref.widthRatio[k]!;
    const wu = user.widthRatio[k]!;
    if (!(wr > 0) || !(wu > 0)) continue;
    frames += 1;
    const wide = Math.max(wr, wu);
    const narrow = Math.min(wr, wu);
    const proportions = wide >= CAMERA_OPEN_WIDTH_RATIO && wide > CAMERA_PROPORTION_MAX_FACTOR * narrow;
    const opposite = ref.facing[k]! * user.facing[k]! < 0;
    if (proportions || opposite) mismatched += 1;
  }
  return frames > 0 ? mismatched / frames : 0;
}

/** Best share of range frames in which any single arm or leg is fully measurable on one side. */
function limbVisibleShare(seq: PreparedSequence, pad: number, n: number): number {
  let best = 0;
  for (const part of LIMB_PARTS) {
    let frames = 0;
    let segments = 0;
    for (let s = 0; s < SEGMENT_COUNT; s += 1) {
      if (SEGMENTS[s]!.part !== part) continue;
      segments += 1;
      for (let a = 0; a < n; a += 1) {
        if (seq.segWeight[(pad + a) * SEGMENT_COUNT + s]! > 0) frames += 1;
      }
    }
    if (segments > 0) best = Math.max(best, frames / (n * segments));
  }
  return best;
}

/** Everything the feedback finders read from the shape alignment. */
interface FeedbackContext {
  ref: PreparedSequence;
  /** User, already shifted by the global lag. */
  user: PreparedSequence;
  pad: number;
  n: number;
  fps: number;
  /** DTW path (reference frame, user frame) and, per reference frame, where its pairs start. */
  path: ReadonlyArray<readonly [number, number]>;
  firstMatch: Int32Array;
  refTimeOfFrame: (a: number) => number;
  userTimeOfFrame: (b: number) => number;
  countAt: CountLabeller | undefined;
}

/** User time range matched with reference frames [from, to] (inclusive) on the DTW path. */
function userRangeOf(ctx: FeedbackContext, from: number, to: number): { start: number; end: number } {
  const first = ctx.path[ctx.firstMatch[from]!];
  const lastIndex = Math.min(ctx.path.length, ctx.firstMatch[Math.min(ctx.n, to + 1)]!) - 1;
  const last = ctx.path[lastIndex];
  const startFrame = first ? first[1] : from;
  const endFrame = last ? last[1] : to;
  return { start: ctx.userTimeOfFrame(startFrame), end: ctx.userTimeOfFrame(endFrame + 1) };
}

function labels(countAt: CountLabeller | undefined, startSec: number, endSec: number) {
  return {
    countStart: safeLabel(countAt, startSec),
    // The end is exclusive: name the last count that is still inside.
    countEnd: safeLabel(countAt, Math.max(startSec, endSec - 1e-3)),
  };
}

function timingFeedback(
  windows: readonly TimingWindow[],
  globalLag: { lagSec: number | null; confidence: number },
  cfg: {
    refStartSec: number;
    refEndSec: number;
    resolutionSec: number;
    offsetSec: number;
    countAt: CountLabeller | undefined;
    minConfidence: number;
  },
): FeedbackItem[] {
  const { refStartSec, refEndSec, resolutionSec, offsetSec, countAt } = cfg;
  const threshold = Math.max(TIMING_FEEDBACK_MIN_LAG_SEC, 0.75 * resolutionSec);
  const isFlagged = (w: { lagSec: number | null; confidence: number }): w is { lagSec: number; confidence: number } =>
    w.lagSec !== null && Math.abs(w.lagSec) >= threshold && w.confidence >= cfg.minConfidence;
  const flagged = windows
    .filter((w): w is TimingWindow & { lagSec: number } => isFlagged(w))
    .sort((x, y) => x.startSec - y.startSec);

  const item = (start: number, end: number, lag: number, confidence: number): FeedbackItem => ({
    kind: lag > 0 ? 'timing-late' : 'timing-early',
    category: 'timing',
    refStartSec: start,
    refEndSec: end,
    userStartSec: start + offsetSec + lag,
    userEndSec: end + offsetSec + lag,
    ...labels(countAt, start, end),
    part: null,
    joint: null,
    segment: null,
    value: Math.abs(lag),
    unit: 'sec',
    evidence: { lagSec: lag, frames: Math.round((end - start) / resolutionSec) + 1 },
    confidence: clamp01(confidence),
    severity: clamp01(Math.abs(lag) / 0.5),
  });

  // Neighbouring windows that are off in the same direction are one finding, not several.
  const items: FeedbackItem[] = [];
  let group: Array<TimingWindow & { lagSec: number }> = [];
  const flush = (): void => {
    if (group.length === 0) return;
    let weight = 0;
    let lag = 0;
    let end = group[0]!.endSec;
    for (const w of group) {
      weight += w.confidence;
      lag += w.confidence * w.lagSec;
      end = Math.max(end, w.endSec);
    }
    if (weight > 0) items.push(item(group[0]!.startSec, end, lag / weight, weight / group.length));
    group = [];
  };
  let groupEnd = Number.NEGATIVE_INFINITY;
  for (const w of flagged) {
    const sameDirection = group.length > 0 && Math.sign(group[0]!.lagSec) === Math.sign(w.lagSec);
    if (!sameDirection || w.startSec > groupEnd + 1e-6) flush();
    group.push(w);
    groupEnd = group.length === 1 ? w.endSec : Math.max(groupEnd, w.endSec);
  }
  flush();

  if (items.length === 0 && isFlagged(globalLag)) {
    items.push(item(refStartSec, refEndSec, globalLag.lagSec, globalLag.confidence));
  }
  return items;
}

interface SegmentRun {
  segment: number;
  /** First and last reference frame (inclusive). */
  from: number;
  to: number;
  frames: number;
  meanErrorDeg: number;
  confidence: number;
}

/** Stretches where one segment's direction error stays at or above the threshold long enough. */
function findSegmentRuns(error: Float64Array, weight: Float64Array, n: number, fps: number): SegmentRun[] {
  const half = Math.max(1, Math.round(0.1 * fps));
  const minFrames = Math.max(2, Math.ceil(SHAPE_FEEDBACK_MIN_SEC * fps - 1e-9));
  const maxGap = Math.floor(SHAPE_FEEDBACK_MAX_GAP_SEC * fps + 1e-9);
  const runs: SegmentRun[] = [];
  const above = new Uint8Array(n);

  for (let s = 0; s < SEGMENT_COUNT; s += 1) {
    // Short weighted moving average so a single noisy frame neither starts nor splits a run.
    for (let a = 0; a < n; a += 1) {
      above[a] = 0;
      if (weight[a * SEGMENT_COUNT + s]! <= 0) continue;
      let sum = 0;
      let total = 0;
      for (let i = Math.max(0, a - half); i <= Math.min(n - 1, a + half); i += 1) {
        const w = weight[i * SEGMENT_COUNT + s]!;
        if (w <= 0) continue;
        sum += w * error[i * SEGMENT_COUNT + s]!;
        total += w;
      }
      if (total > 0 && sum / total >= SHAPE_FEEDBACK_MIN_DEG) above[a] = 1;
    }

    const close = (from: number, to: number): void => {
      if (to - from + 1 < minFrames) return;
      let sum = 0;
      let total = 0;
      let measured = 0;
      for (let a = from; a <= to; a += 1) {
        const w = weight[a * SEGMENT_COUNT + s]!;
        if (w <= 0) continue;
        sum += w * error[a * SEGMENT_COUNT + s]!;
        total += w;
        measured += 1;
      }
      if (total <= 0) return;
      const frames = to - from + 1;
      const meanErrorDeg = sum / total;
      // The run was found on the smoothed error; only report it when the plain mean agrees.
      if (meanErrorDeg < SHAPE_FEEDBACK_MIN_DEG) return;
      runs.push({
        segment: s,
        from,
        to,
        frames,
        meanErrorDeg,
        confidence: clamp01(total / measured) * (measured / frames),
      });
    };

    let start = -1;
    let lastAbove = -1;
    for (let a = 0; a < n; a += 1) {
      if (above[a] !== 1) {
        if (start >= 0 && a - lastAbove > maxGap) {
          close(start, lastAbove);
          start = -1;
        }
        continue;
      }
      if (start < 0) start = a;
      lastAbove = a;
    }
    if (start >= 0) close(start, lastAbove);
  }
  return runs;
}

/**
 * Extra evidence for a shape finding on segment `s` over reference frames [from, to]: the joint
 * angle difference at the segment's joint and whether the user's segment pointed consistently
 * higher or lower in the picture.
 */
function shapeEvidence(
  ctx: FeedbackContext,
  s: number,
  from: number,
  to: number,
): { jointAngleDiffDeg?: number; direction?: 'higher' | 'lower'; frames: number } {
  const { ref, user, pad, path, firstMatch } = ctx;
  const jointDef = JOINT_ANGLES.find((j) => j.limb === s);
  let jointSum = 0;
  let jointWeight = 0;
  let shiftSum = 0;
  let shiftWeight = 0;
  let lower = 0;
  let higher = 0;
  let pairs = 0;
  const end = firstMatch[Math.min(ctx.n, to + 1)]!;
  for (let i = firstMatch[from]!; i < end; i += 1) {
    const [a, b] = path[i]!;
    const r = (pad + a) * SEGMENT_COUNT;
    const u = (pad + b) * SEGMENT_COUNT;
    const w = Math.min(ref.segWeight[r + s]!, user.segWeight[u + s]!);
    if (w <= 0) continue;
    pairs += 1;
    // y grows downwards: a larger sine means the segment points further down.
    const shift = Math.sin(user.segAngle[u + s]!) - Math.sin(ref.segAngle[r + s]!);
    shiftSum += w * shift;
    shiftWeight += w;
    if (shift > 0) lower += 1;
    else if (shift < 0) higher += 1;
    if (jointDef) {
      const wj = Math.min(w, ref.segWeight[r + jointDef.base]!, user.segWeight[u + jointDef.base]!);
      if (wj <= 0) continue;
      const refJoint = wrapPi(ref.segAngle[r + s]! - ref.segAngle[r + jointDef.base]!);
      const userJoint = wrapPi(user.segAngle[u + s]! - user.segAngle[u + jointDef.base]!);
      jointSum += wj * Math.abs(wrapPi(userJoint - refJoint)) * RAD_TO_DEG;
      jointWeight += wj;
    }
  }
  const out: { jointAngleDiffDeg?: number; direction?: 'higher' | 'lower'; frames: number } = { frames: pairs };
  if (jointWeight > 0) out.jointAngleDiffDeg = jointSum / jointWeight;
  if (shiftWeight > 0 && pairs > 0) {
    const meanShift = shiftSum / shiftWeight;
    if (meanShift >= DIRECTION_MIN_SHIFT && lower >= DIRECTION_AGREEMENT * pairs) out.direction = 'lower';
    else if (meanShift <= -DIRECTION_MIN_SHIFT && higher >= DIRECTION_AGREEMENT * pairs) out.direction = 'higher';
  }
  return out;
}

function shapeFeedback(
  ctx: FeedbackContext,
  error: Float64Array,
  weight: Float64Array,
  scoredParts: ReadonlySet<BodyPart>,
): FeedbackItem[] {
  const runs = findSegmentRuns(error, weight, ctx.n, ctx.fps);
  const items: FeedbackItem[] = [];

  for (const part of BODY_PARTS) {
    if (!scoredParts.has(part)) continue;
    const partRuns = runs.filter((r) => SEGMENTS[r.segment]!.part === part).sort((x, y) => x.from - y.from);
    let cluster: SegmentRun[] = [];
    let clusterEnd = -1;

    const flush = (): void => {
      if (cluster.length === 0) return;
      // Evidence per segment inside this cluster: error summed over its frames.
      const bySegment = new Map<number, { frames: number; errorFrames: number; confidenceFrames: number }>();
      for (const run of cluster) {
        const e = bySegment.get(run.segment) ?? { frames: 0, errorFrames: 0, confidenceFrames: 0 };
        e.frames += run.frames;
        e.errorFrames += run.meanErrorDeg * run.frames;
        e.confidenceFrames += run.confidence * run.frames;
        bySegment.set(run.segment, e);
      }
      let primary = -1;
      let primaryEvidence = 0;
      for (const [segment, e] of bySegment) {
        if (e.errorFrames > primaryEvidence) {
          primary = segment;
          primaryEvidence = e.errorFrames;
        }
      }
      // When the upper arm / thigh is off about as much as the forearm / shin that hangs from it,
      // the joint nearer the torso is the one to fix.
      for (const [segment, e] of bySegment) {
        if (SEGMENTS[segment]!.proximal && e.errorFrames >= 0.7 * primaryEvidence) primary = segment;
      }
      const chosen = bySegment.get(primary);
      if (chosen) {
        const from = cluster[0]!.from;
        const to = clusterEnd;
        const angleDiffDeg = chosen.errorFrames / chosen.frames;
        const def = SEGMENTS[primary]!;
        const refStartSec = ctx.refTimeOfFrame(from);
        const refEndSec = ctx.refTimeOfFrame(to + 1);
        const user = userRangeOf(ctx, from, to);
        const extra = shapeEvidence(ctx, primary, from, to);
        items.push({
          kind: 'shape-angle',
          category: 'shape',
          refStartSec,
          refEndSec,
          userStartSec: user.start,
          userEndSec: user.end,
          ...labels(ctx.countAt, refStartSec, refEndSec),
          part,
          joint: def.joint ?? null,
          segment: def.key,
          value: angleDiffDeg,
          unit: 'deg',
          evidence: { angleDiffDeg, ...extra },
          confidence: clamp01(chosen.confidenceFrames / chosen.frames),
          severity: clamp01(angleDiffDeg / ZERO_SIMILARITY_DEG),
        });
      }
      cluster = [];
    };

    for (const run of partRuns) {
      if (cluster.length > 0 && run.from > clusterEnd) flush();
      cluster.push(run);
      clusterEnd = cluster.length === 1 ? run.to : Math.max(clusterEnd, run.to);
    }
    flush();
  }
  return items;
}

interface RangeFinding {
  joint: JointName;
  part: BodyPart;
  limb: number;
  proximal: boolean;
  /** Reference frames [from, to). */
  from: number;
  to: number;
  refDeg: number;
  userDeg: number;
  pairs: number;
  ratio: number;
  confidence: number;
  severity: number;
}

/**
 * Range of one joint angle over reference frames [from, to), measured for both sides on the frame
 * pairs of the shape alignment (global lag removed, narrow-band DTW), so that being a little off
 * the beat does not show up as a different range. Range = 95th − 5th percentile of the unwrapped
 * angle. `noiseBandDeg` is how much the two ranges could differ through landmark jitter alone.
 */
function measureRange(
  ctx: FeedbackContext,
  base: number,
  limb: number,
  from: number,
  to: number,
): { refDeg: number; userDeg: number; noiseBandDeg: number; confidence: number; pairs: number } | null {
  const { ref, user, pad, path, firstMatch } = ctx;
  const refAngles: number[] = [];
  const userAngles: number[] = [];
  let refPrev = 0;
  let userPrev = 0;
  let refAcc = 0;
  let userAcc = 0;
  let weightTotal = 0;
  let refNoise = 0;
  let userNoise = 0;
  let measuredFrames = 0;
  let lastFrame = -1;
  for (let i = firstMatch[from]!; i < firstMatch[to]!; i += 1) {
    const pair = path[i]!;
    const kr = (pad + pair[0]) * SEGMENT_COUNT;
    const ku = (pad + pair[1]) * SEGMENT_COUNT;
    const wr = Math.min(ref.segWeight[kr + base]!, ref.segWeight[kr + limb]!);
    const wu = Math.min(user.segWeight[ku + base]!, user.segWeight[ku + limb]!);
    if (wr <= 0 || wu <= 0) continue;
    const r = wrapPi(ref.segAngle[kr + limb]! - ref.segAngle[kr + base]!);
    const u = wrapPi(user.segAngle[ku + limb]! - user.segAngle[ku + base]!);
    if (refAngles.length === 0) {
      refAcc = r;
      userAcc = u;
    } else {
      refAcc += wrapPi(r - refPrev);
      userAcc += wrapPi(u - userPrev);
    }
    refPrev = r;
    userPrev = u;
    refAngles.push(refAcc);
    userAngles.push(userAcc);
    weightTotal += Math.min(wr, wu);
    refNoise += ref.segNoise[kr + base]! ** 2 + ref.segNoise[kr + limb]! ** 2;
    userNoise += user.segNoise[ku + base]! ** 2 + user.segNoise[ku + limb]! ** 2;
    if (pair[0] !== lastFrame) {
      measuredFrames += 1;
      lastFrame = pair[0];
    }
  }
  const frames = to - from;
  const pairs = refAngles.length;
  if (measuredFrames < Math.max(8, Math.ceil(RANGE_MIN_FRAME_SHARE * frames))) return null;
  refAngles.sort((x, y) => x - y);
  userAngles.sort((x, y) => x - y);
  const sigmaDeg = (Math.sqrt(refNoise / pairs) + Math.sqrt(userNoise / pairs)) * RAD_TO_DEG;
  return {
    refDeg: (quantileSorted(refAngles, 0.95) - quantileSorted(refAngles, 0.05)) * RAD_TO_DEG,
    userDeg: (quantileSorted(userAngles, 0.95) - quantileSorted(userAngles, 0.05)) * RAD_TO_DEG,
    noiseBandDeg: RANGE_NOISE_SIGMAS * sigmaDeg,
    confidence: clamp01(weightTotal / pairs) * (measuredFrames / frames),
    pairs,
  };
}

function rangeFeedback(
  ctx: FeedbackContext,
  windows: ReadonlyArray<{ from: number; to: number }>,
  scoredParts: ReadonlySet<BodyPart>,
  shapeItems: readonly FeedbackItem[],
): FeedbackItem[] {
  const judge = (def: (typeof JOINT_ANGLES)[number], from: number, to: number): RangeFinding | null => {
    const m = measureRange(ctx, def.base, def.limb, from, to);
    if (!m || m.refDeg < RANGE_MIN_REFERENCE_DEG) return null;
    // The difference has to clear both a fixed floor and what jitter alone could produce.
    const difference = Math.abs(m.userDeg - m.refDeg);
    if (difference < Math.max(RANGE_MIN_DIFFERENCE_DEG, m.noiseBandDeg)) return null;
    const ratio = m.userDeg / m.refDeg;
    if (ratio > RANGE_RATIO_LOW && ratio < RANGE_RATIO_HIGH) return null;
    return {
      joint: def.joint,
      part: def.part,
      limb: def.limb,
      proximal: def.proximal,
      from,
      to,
      refDeg: m.refDeg,
      userDeg: m.userDeg,
      pairs: m.pairs,
      ratio,
      confidence: m.confidence * clamp01(1 - m.noiseBandDeg / (2 * difference)),
      severity: clamp01(Math.abs(Math.log2(Math.max(ratio, 0.01))) / 2),
    };
  };

  const findings: RangeFinding[] = [];
  const ordered = [...windows].sort((x, y) => x.from - y.from);
  for (const def of JOINT_ANGLES) {
    if (!scoredParts.has(def.part)) continue;
    const flagged: RangeFinding[] = [];
    for (const w of ordered) {
      const found = judge(def, w.from, w.to);
      if (found) flagged.push(found);
    }
    // Overlapping windows off in the same direction are re-measured as one stretch.
    let i = 0;
    while (i < flagged.length) {
      let merged = flagged[i]!;
      let j = i + 1;
      while (j < flagged.length) {
        const next = flagged[j]!;
        if (next.from > merged.to || next.ratio < 1 !== merged.ratio < 1) break;
        const joined = judge(def, merged.from, Math.max(merged.to, next.to));
        if (!joined || joined.ratio < 1 !== merged.ratio < 1) break;
        merged = joined;
        j += 1;
      }
      findings.push(merged);
      i = j;
    }
  }

  // One finding per part and stretch: the more severe joint (the one nearer the torso on a tie).
  findings.sort((x, y) => y.severity - x.severity || Number(y.proximal) - Number(x.proximal) || x.from - y.from);
  const kept: RangeFinding[] = [];
  for (const f of findings) {
    const shadowed = kept.some((k) => k.part === f.part && f.from < k.to && k.from < f.to);
    if (!shadowed) kept.push(f);
  }

  const items: FeedbackItem[] = [];
  for (const f of kept) {
    const start = ctx.refTimeOfFrame(f.from);
    const end = ctx.refTimeOfFrame(f.to);
    if (end > start) {
      // A pose held at an offset changes the angle range by itself (wider when it starts and ends
      // inside the window, narrower when it coincides with the reference's swing). Where that
      // offset is already reported as a shape finding, a range finding on top is the same
      // observation twice.
      let covered = 0;
      for (const shape of shapeItems) {
        if (shape.part !== f.part) continue;
        covered += Math.max(0, Math.min(end, shape.refEndSec) - Math.max(start, shape.refStartSec));
      }
      if (covered >= RANGE_SHAPE_OVERLAP_SHARE * (end - start)) continue;
    }
    const user = userRangeOf(ctx, f.from, f.to - 1);
    items.push({
      kind: f.ratio < 1 ? 'range-smaller' : 'range-larger',
      category: 'shape',
      refStartSec: start,
      refEndSec: end,
      userStartSec: user.start,
      userEndSec: user.end,
      ...labels(ctx.countAt, start, end),
      part: f.part,
      joint: f.joint,
      segment: SEGMENTS[f.limb]!.key,
      value: f.ratio,
      unit: 'ratio',
      evidence: { refRangeDeg: f.refDeg, userRangeDeg: f.userDeg, frames: f.pairs },
      confidence: clamp01(f.confidence),
      severity: f.severity,
    });
  }
  return items;
}

/** Feedback intervals merged per reason (range findings count as shape), sorted by start. */
function reviewRanges(feedback: readonly FeedbackItem[]): ReviewRange[] {
  const out: ReviewRange[] = [];
  for (const reason of ['timing', 'shape'] as const) {
    const items = feedback.filter((f) => f.category === reason).sort((x, y) => x.refStartSec - y.refStartSec);
    let current: ReviewRange | null = null;
    for (const f of items) {
      if (current && f.refStartSec <= current.endSec + REVIEW_MERGE_GAP_SEC) {
        current.endSec = Math.max(current.endSec, f.refEndSec);
        current.score = Math.max(current.score, f.severity);
      } else {
        current = { startSec: f.refStartSec, endSec: f.refEndSec, reason, score: f.severity };
        out.push(current);
      }
    }
  }
  return out.sort((x, y) => x.startSec - y.startSec || x.reason.localeCompare(y.reason));
}
