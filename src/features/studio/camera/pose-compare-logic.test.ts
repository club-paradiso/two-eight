import { describe, expect, it } from 'vitest';
import { comparePoses } from '@/engines/comparison';
import type { ComparisonResult, FeedbackItem } from '@/engines/comparison';
import { makeDancer } from '@/engines/comparison/testing/synthetic-dancer';
import { createGrid } from '@/engines/counts/grid';
import { dictionaries } from '@/i18n/dictionary';
import {
  IN_TIME_SEC,
  buildPoseReport,
  compareRange,
  countLabellerFromGrid,
  countText,
  failureKind,
  feedbackText,
  referenceRangeFor,
  sequenceSpan,
} from './pose-compare-logic';

const en = dictionaries.en.analysis.pose;
const ko = dictionaries.ko.analysis.pose;
const num = (value: number, digits: number) => value.toFixed(digits);

function item(over: Partial<FeedbackItem>): FeedbackItem {
  return {
    kind: 'shape-angle',
    category: 'shape',
    refStartSec: 1,
    refEndSec: 2,
    userStartSec: 1.5,
    userEndSec: 2.5,
    countStart: null,
    countEnd: null,
    part: 'rightArm',
    joint: 'rightElbow',
    segment: 'rightForearm',
    value: 38.4,
    unit: 'deg',
    evidence: { frames: 12 },
    confidence: 0.8,
    severity: 0.5,
    ...over,
  };
}

describe('referenceRangeFor', () => {
  it('maps the take onto the reference axis (refTime = takeTime − offset) and pads it', () => {
    expect(referenceRangeFor({ referenceDurationSec: 60, takeDurationSec: 10, offsetSec: -5 })).toEqual({ startSec: 5, endSec: 15 });
    expect(referenceRangeFor({ referenceDurationSec: 60, takeDurationSec: 10, offsetSec: -5, padSec: 1 })).toEqual({ startSec: 4, endSec: 16 });
  });

  it('clamps to the reference: a take that starts before the video starts at 0', () => {
    expect(referenceRangeFor({ referenceDurationSec: 8, takeDurationSec: 10, offsetSec: 2, padSec: 1 })).toEqual({ startSec: 0, endSec: 8 });
  });

  it('analyses to the end of the reference when the take length is unknown', () => {
    expect(referenceRangeFor({ referenceDurationSec: 30, takeDurationSec: undefined, offsetSec: -3 })).toEqual({ startSec: 3, endSec: 30 });
    expect(referenceRangeFor({ referenceDurationSec: null, takeDurationSec: undefined, offsetSec: -3 })).toEqual({ startSec: 3, endSec: undefined });
  });

  it('returns null when the take lies entirely outside the reference', () => {
    expect(referenceRangeFor({ referenceDurationSec: 10, takeDurationSec: 5, offsetSec: -20 })).toBeNull();
    expect(referenceRangeFor({ referenceDurationSec: 10, takeDurationSec: 5, offsetSec: 6 })).toBeNull();
  });

  it('treats a non-finite offset as no offset and ignores non-positive durations', () => {
    expect(referenceRangeFor({ referenceDurationSec: 10, takeDurationSec: 4, offsetSec: Number.NaN })).toEqual({ startSec: 0, endSec: 4 });
    expect(referenceRangeFor({ referenceDurationSec: 10, takeDurationSec: 0, offsetSec: 0 })).toEqual({ startSec: 0, endSec: 10 });
  });
});

describe('sequenceSpan / compareRange', () => {
  it('spans first sample to one sample past the last', () => {
    expect(sequenceSpan({ times: new Float32Array([2, 2.5, 3]), sampleFps: 2 })).toEqual({ startSec: 2, endSec: 3.5 });
    expect(sequenceSpan({ times: new Float32Array(0), sampleFps: 12 })).toBeNull();
  });

  it('intersects the reference with the take shifted onto the reference axis', () => {
    // take time = ref time + offset; take [0, 10] with offset −5 covers ref [5, 15].
    expect(compareRange({ startSec: 4, endSec: 16 }, { startSec: 0, endSec: 10 }, -5)).toEqual({ startSec: 5, endSec: 15 });
    expect(compareRange({ startSec: 0, endSec: 8 }, { startSec: 0, endSec: 10 }, 2)).toEqual({ startSec: 0, endSec: 8 });
  });

  it('is null without overlap or without one of the sequences', () => {
    expect(compareRange({ startSec: 0, endSec: 5 }, { startSec: 0, endSec: 3 }, 10)).toBeNull();
    expect(compareRange(null, { startSec: 0, endSec: 3 }, 0)).toBeNull();
  });
});

describe('countLabellerFromGrid', () => {
  it('names eight-counts from the grid, 1-based, and nothing before the first "1"', () => {
    const grid = { ...createGrid(120, 0.5), countOffset: 0, pickupCounts: 0 };
    const countAt = countLabellerFromGrid(grid)!;
    expect(countAt(0.5)).toEqual({ count: 1, phrase: 1 });
    expect(countAt(0.5 + 0.5 * 4)).toEqual({ count: 5, phrase: 1 });
    expect(countAt(0.5 + 0.5 * 9)).toEqual({ count: 2, phrase: 2 });
    expect(countAt(0.2)).toBeNull();
  });

  it('is undefined without a usable grid', () => {
    expect(countLabellerFromGrid(null)).toBeUndefined();
    expect(countLabellerFromGrid({ segments: [], countsPerPhrase: 8, countOffset: 0, pickupCounts: 0 })).toBeUndefined();
  });
});

describe('buildPoseReport (real engine output)', () => {
  const reference = makeDancer({ durationSec: 8 });
  const range = { refStartSec: 0, refEndSec: 8 };

  it('a dancer 0.3 s late: timing reads "behind" with the measured lag', () => {
    const result = comparePoses(reference, makeDancer({ durationSec: 8, delaySec: 0.3 }), range);
    const report = buildPoseReport(result);
    expect(report.kind).toBe('ok');
    if (report.kind !== 'ok') return;
    expect(report.timing.kind).toBe('behind');
    if (report.timing.kind === 'behind') expect(report.timing.sec).toBeCloseTo(result.timing.globalLagSec!, 6);
    expect(report.coverage).toBe(result.validFrameRatio);
    expect(report.methodVersion).toBe(result.method.version);
    // Every row is an engine finding; nothing is added.
    expect(report.timingRows.length + report.shapeRows.length).toBe(result.feedback.length);
  });

  it('an identical dance: in time, no invented findings', () => {
    const result = comparePoses(reference, makeDancer({ durationSec: 8 }), range);
    const report = buildPoseReport(result);
    expect(report.kind).toBe('ok');
    if (report.kind !== 'ok') return;
    expect(report.timing).toEqual({ kind: 'in-time', withinSec: IN_TIME_SEC });
    expect(report.shapeRows).toHaveLength(result.feedback.filter((f) => f.category === 'shape').length);
    expect(report.unmeasuredParts).toEqual([]);
  });

  it('a user who is mostly not detected: the engine’s "pose not visible", nothing else', () => {
    const user = makeDancer({ durationSec: 8, detected: (frame) => frame % 10 < 3 });
    const report = buildPoseReport(comparePoses(reference, user, range));
    expect(report).toEqual({ kind: 'insufficient', reason: 'pose-not-visible' });
  });

  it('a side-on user against a frontal reference: camera-angle mismatch', () => {
    const result = comparePoses(reference, makeDancer({ durationSec: 8, yaw: 1.3 }), range);
    const report = buildPoseReport(result);
    expect(result.status).toBe('insufficient');
    expect(report).toEqual({ kind: 'insufficient', reason: result.reason });
  });
});

describe('buildPoseReport (shaped results)', () => {
  const base = comparePoses(makeDancer({ durationSec: 8 }), makeDancer({ durationSec: 8 }), { refStartSec: 0, refEndSec: 8 });

  it('unmeasured lag stays unmeasured; rows are split by category and sorted by time', () => {
    const result: ComparisonResult = {
      ...base,
      timing: { ...base.timing, globalLagSec: null, confidence: 0.1 },
      shape: { ...base.shape, parts: { ...base.shape.parts, leftLeg: { similarity: null, confidence: 0.1 }, torso: { similarity: null, confidence: 0 } } },
      feedback: [
        item({ refStartSec: 5, severity: 0.9 }),
        item({ kind: 'timing-late', category: 'timing', refStartSec: 3, part: null, joint: null, segment: null, value: 0.2, unit: 'sec' }),
        item({ kind: 'range-smaller', refStartSec: 1, value: 0.5, unit: 'ratio' }),
      ],
    };
    const report = buildPoseReport(result);
    if (report.kind !== 'ok') throw new Error('expected ok');
    expect(report.timing).toEqual({ kind: 'unmeasured' });
    expect(report.timingRows.map((f) => f.refStartSec)).toEqual([3]);
    expect(report.shapeRows.map((f) => f.refStartSec)).toEqual([1, 5]);
    expect(report.unmeasuredParts).toEqual(['torso', 'leftLeg']);
  });

  it('a negative lag is "ahead"; |lag| below the in-time threshold is "in time"', () => {
    const ahead = buildPoseReport({ ...base, timing: { ...base.timing, globalLagSec: -0.25 } });
    expect(ahead.kind === 'ok' && ahead.timing).toEqual({ kind: 'ahead', sec: 0.25 });
    const close = buildPoseReport({ ...base, timing: { ...base.timing, globalLagSec: IN_TIME_SEC - 0.01 } });
    expect(close.kind === 'ok' && close.timing.kind).toBe('in-time');
  });

  it('an insufficient result without a reason is reported as low confidence, never as ok', () => {
    expect(buildPoseReport({ ...base, status: 'insufficient', reason: undefined })).toEqual({ kind: 'insufficient', reason: 'low-confidence' });
  });
});

describe('feedbackText', () => {
  it('timing rows', () => {
    expect(feedbackText(item({ kind: 'timing-late', category: 'timing', value: 0.234, unit: 'sec' }), en, num).headline).toBe('0.23 s behind');
    expect(feedbackText(item({ kind: 'timing-early', category: 'timing', value: 0.2, unit: 'sec' }), ko, num).headline).toBe('0.20초 빠름');
  });

  it('limb direction, with the measured direction and joint angle as evidence', () => {
    const text = feedbackText(item({ evidence: { frames: 10, direction: 'lower', jointAngleDiffDeg: 12.2 } }), en, num);
    expect(text).toEqual({ headline: 'Right forearm pointed 38° differently, ending lower', detail: 'Right elbow angle: 12° apart' });
    expect(feedbackText(item({}), en, num)).toEqual({ headline: 'Right forearm pointed 38° differently', detail: null });
    expect(feedbackText(item({ evidence: { frames: 3, direction: 'higher' } }), ko, num).headline).toBe('오른쪽 아래팔 방향이 38° 달랐고, 더 높게 끝났어요');
  });

  it('range of motion shows both measured ranges, or a dash when one is missing', () => {
    const smaller = item({ kind: 'range-smaller', value: 0.5, unit: 'ratio', joint: 'leftKnee', evidence: { frames: 20, userRangeDeg: 30, refRangeDeg: 60 } });
    expect(feedbackText(smaller, en, num).headline).toBe('Left knee: smaller range of motion (you 30°, video 60°)');
    const larger = item({ kind: 'range-larger', value: 1.6, unit: 'ratio', joint: 'leftKnee', evidence: { frames: 20, refRangeDeg: 40 } });
    expect(feedbackText(larger, en, num).headline).toBe('Left knee: larger range of motion (you –, video 40°)');
  });
});

describe('countText / failureKind', () => {
  it('count labels', () => {
    expect(countText({ phrase: 2, count: 5 }, en.count)).toBe('eight 2, count 5');
    expect(countText({ phrase: 2, count: 5 }, ko.count)).toBe('2번째 에잇 5');
    expect(countText(null, en.count)).toBeNull();
  });

  it('engine error codes map to plain-language buckets', () => {
    expect(failureKind('assets-missing')).toBe('assets-missing');
    expect(failureKind('inference-timeout')).toBe('inference');
    expect(failureKind('closed')).toBe('inference');
    expect(failureKind('video-unreadable')).toBe('video-unreadable');
    expect(failureKind(null)).toBe('unknown');
  });

  it('every bucket and every insufficient reason has copy in both languages', () => {
    for (const dict of [en, ko]) {
      for (const kind of ['assets-missing', 'init-failed', 'video-unreadable', 'inference', 'unsupported', 'compare', 'unknown'] as const) {
        expect(dict.errors[kind].length).toBeGreaterThan(0);
      }
      for (const reason of ['reference-unavailable', 'pose-not-visible', 'too-short', 'camera-angle-mismatch', 'low-confidence'] as const) {
        expect(dict.insufficient[reason].title.length).toBeGreaterThan(0);
      }
    }
  });
});
