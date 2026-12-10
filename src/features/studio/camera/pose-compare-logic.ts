/**
 * Pure helpers for the Compare panel's movement analysis: which ranges to analyse, which range to
 * compare, and how a `ComparisonResult` becomes rows on screen. No React, no DOM.
 *
 * Integrity: every row comes from a finding the comparison engine measured. Nothing here adds a
 * score, a verdict or a finding of its own; when the engine says it cannot judge, the report says so.
 */
import type {
  BodyPart,
  ComparisonResult,
  CountLabel,
  CountLabeller,
  FeedbackItem,
  InsufficientReason,
} from '@/engines/comparison/types';
import { countAtTime, isValidGrid, type GridLike } from '@/engines/counts/grid';
import type { PoseErrorCode } from '@/engines/pose/errors';
import type { PoseSequence } from '@/engines/pose/types';

/**
 * The reference is analysed this much beyond the take on both sides, so nudging the timing link
 * (the Compare panel's ±0.1 s buttons) keeps the compared range inside what was analysed.
 */
export const REFERENCE_PAD_SEC = 1;

/**
 * Below this |lag| the overall timing reads "in time". It equals the comparison engine's own
 * threshold for reporting a timing finding (TIMING_FEEDBACK_MIN_LAG_SEC in compare.ts), so the
 * summary and the rows never contradict each other.
 */
export const IN_TIME_SEC = 0.12;

export interface TimeRange {
  startSec: number;
  endSec: number;
}

const finitePositive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * The part of the reference a take covers (reference time r ↔ take time r + offsetSec), widened by
 * `padSec`. `endSec` is undefined when the take's length is unknown (analyse to the end).
 * Returns null when the two do not overlap at all.
 */
export function referenceRangeFor(input: {
  referenceDurationSec: number | null | undefined;
  takeDurationSec: number | null | undefined;
  offsetSec: number;
  padSec?: number;
}): { startSec: number; endSec: number | undefined } | null {
  const pad = Math.max(0, input.padSec ?? 0);
  const offset = Number.isFinite(input.offsetSec) ? input.offsetSec : 0;
  const refDuration = finitePositive(input.referenceDurationSec) ? input.referenceDurationSec : null;
  const startSec = Math.max(0, -offset - pad);
  let endSec: number | undefined;
  if (finitePositive(input.takeDurationSec)) {
    endSec = input.takeDurationSec - offset + pad;
    if (refDuration !== null) endSec = Math.min(refDuration, endSec);
  } else if (refDuration !== null) {
    endSec = refDuration;
  }
  if (refDuration !== null && startSec >= refDuration) return null;
  if (endSec !== undefined && endSec <= startSec) return null;
  return { startSec, endSec };
}

/** Time span a pose sequence covers: first sample to one sample past the last. Null when empty. */
export function sequenceSpan(seq: Pick<PoseSequence, 'times' | 'sampleFps'>): TimeRange | null {
  const n = seq.times.length;
  if (n === 0) return null;
  const step = seq.sampleFps > 0 ? 1 / seq.sampleFps : 0;
  return { startSec: seq.times[0]!, endSec: seq.times[n - 1]! + step };
}

/**
 * The range to compare, on the reference axis: where the analysed reference and the analysed take
 * (shifted by the timing link) overlap. Null when they do not overlap at all.
 */
export function compareRange(reference: TimeRange | null, take: TimeRange | null, offsetSec: number): TimeRange | null {
  if (!reference || !take) return null;
  const startSec = Math.max(reference.startSec, take.startSec - offsetSec);
  const endSec = Math.min(reference.endSec, take.endSec - offsetSec);
  return endSec > startSec ? { startSec, endSec } : null;
}

/** Names the count at a reference time from the project's count grid; undefined without a valid grid. */
export function countLabellerFromGrid(grid: GridLike | null | undefined): CountLabeller | undefined {
  if (!isValidGrid(grid)) return undefined;
  return (timeSec: number): CountLabel | null => {
    if (!Number.isFinite(timeSec)) return null;
    const position = countAtTime(grid, timeSec);
    if (position.phraseIndex < 0) return null; // pick-up before the first "1"
    return { count: position.count, phrase: position.phraseIndex + 1 };
  };
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

export type TimingSummary =
  | { kind: 'behind' | 'ahead'; sec: number }
  | { kind: 'in-time'; withinSec: number }
  | { kind: 'unmeasured' };

export type PoseReport =
  | { kind: 'insufficient'; reason: InsufficientReason }
  | {
      kind: 'ok';
      /** Share of the compared range where both bodies were usable, 0..1. */
      coverage: number;
      timing: TimingSummary;
      /** 0..1, the engine's confidence in the overall lag. */
      timingConfidence: number;
      /** Timing findings, in time order. */
      timingRows: FeedbackItem[];
      /** Shape findings (limb direction and range of motion), in time order. */
      shapeRows: FeedbackItem[];
      /** Body parts the engine could not score (measurable in too little of the range). */
      unmeasuredParts: BodyPart[];
      framesCompared: number;
      methodVersion: string;
      methodDescription: string;
    };

const PART_ORDER: BodyPart[] = ['torso', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'];

const byTime = (a: FeedbackItem, b: FeedbackItem) => a.refStartSec - b.refStartSec || b.severity - a.severity;

export function buildPoseReport(result: ComparisonResult): PoseReport {
  if (result.status === 'insufficient') {
    return { kind: 'insufficient', reason: result.reason ?? 'low-confidence' };
  }
  const lag = result.timing.globalLagSec;
  let timing: TimingSummary;
  if (lag === null || !Number.isFinite(lag)) timing = { kind: 'unmeasured' };
  else if (Math.abs(lag) < IN_TIME_SEC) timing = { kind: 'in-time', withinSec: IN_TIME_SEC };
  else timing = { kind: lag > 0 ? 'behind' : 'ahead', sec: Math.abs(lag) };

  return {
    kind: 'ok',
    coverage: result.validFrameRatio,
    timing,
    timingConfidence: result.timing.confidence,
    timingRows: result.feedback.filter((f) => f.category === 'timing').sort(byTime),
    shapeRows: result.feedback.filter((f) => f.category === 'shape').sort(byTime),
    unmeasuredParts: PART_ORDER.filter((part) => result.shape.parts[part].similarity === null),
    framesCompared: result.method.framesCompared,
    methodVersion: result.method.version,
    methodDescription: result.method.description,
  };
}

/* ------------------------------------------------------------------ */
/* Row text                                                            */
/* ------------------------------------------------------------------ */

/** The slice of the dictionary the row text needs (`t.analysis.pose`). */
export interface PoseRowStrings {
  behind: string;
  ahead: string;
  angle: string;
  angleHigher: string;
  angleLower: string;
  jointAngle: string;
  rangeSmaller: string;
  rangeLarger: string;
  seconds: string;
  degrees: string;
  count: string;
  segments: Record<string, string>;
  joints: Record<string, string>;
  bodyParts: Record<BodyPart, string>;
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);

/**
 * Plain-language text for one finding: a headline and, where the engine gave one, a second line
 * of evidence. `num(value, digits)` formats a number for the current language.
 */
export function feedbackText(
  item: FeedbackItem,
  s: PoseRowStrings,
  num: (value: number, digits: number) => string,
): { headline: string; detail: string | null } {
  const sec = (value: number) => fill(s.seconds, { n: num(value, 2) });
  const deg = (value: number) => fill(s.degrees, { n: num(value, 0) });
  switch (item.kind) {
    case 'timing-late':
      return { headline: fill(s.behind, { n: sec(item.value) }), detail: null };
    case 'timing-early':
      return { headline: fill(s.ahead, { n: sec(item.value) }), detail: null };
    case 'shape-angle': {
      const segment = item.segment ? (s.segments[item.segment] ?? item.segment) : item.part ? s.bodyParts[item.part] : '';
      const template = item.evidence.direction === 'higher' ? s.angleHigher : item.evidence.direction === 'lower' ? s.angleLower : s.angle;
      const jointDiff = item.evidence.jointAngleDiffDeg;
      const joint = item.joint ? (s.joints[item.joint] ?? item.joint) : null;
      return {
        headline: fill(template, { segment, n: deg(item.value) }),
        detail: joint && jointDiff !== undefined && Number.isFinite(jointDiff) ? fill(s.jointAngle, { joint, n: deg(jointDiff) }) : null,
      };
    }
    case 'range-smaller':
    case 'range-larger': {
      const joint = item.joint ? (s.joints[item.joint] ?? item.joint) : item.part ? s.bodyParts[item.part] : '';
      const user = item.evidence.userRangeDeg;
      const ref = item.evidence.refRangeDeg;
      const template = item.kind === 'range-smaller' ? s.rangeSmaller : s.rangeLarger;
      return {
        headline: fill(template, {
          joint,
          user: user !== undefined && Number.isFinite(user) ? deg(user) : '–',
          ref: ref !== undefined && Number.isFinite(ref) ? deg(ref) : '–',
        }),
        detail: null,
      };
    }
  }
}

/** "eight 2, count 5", or null when the engine had no count for the start of the finding. */
export function countText(label: CountLabel | null, template: string): string | null {
  if (!label) return null;
  return fill(template, { phrase: String(label.phrase), count: String(label.count) });
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type PoseFailureKind = 'assets-missing' | 'init-failed' | 'video-unreadable' | 'inference' | 'unsupported' | 'compare' | 'unknown';

/** Plain-language bucket for an engine error code (the exact code goes behind "Details"). */
export function failureKind(code: PoseErrorCode | 'compare' | null): PoseFailureKind {
  switch (code) {
    case 'assets-missing':
    case 'init-failed':
    case 'video-unreadable':
    case 'unsupported':
    case 'compare':
      return code;
    case 'inference-failed':
    case 'inference-timeout':
    case 'frame-unavailable':
    case 'closed':
      return 'inference';
    default:
      return 'unknown';
  }
}
