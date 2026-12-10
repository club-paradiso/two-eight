import { describe, expect, it } from 'vitest';
import { alignmentFromCapture, chooseAlignment, recordingTimeForReference, referenceTimeForRecording } from './alignment';

describe('alignmentFromCapture', () => {
  it('extrapolates the reference time to the recorder start at rate 1', () => {
    const a = alignmentFromCapture({ referenceMediaTimeAtStart: 12.0, referenceTimeSampledAtPerfMs: 5000, recorderStartPerfMs: 5250, playbackRate: 1 });
    expect(a.referenceTimeAtStartSec).toBeCloseTo(12.25, 9);
    expect(a.alignOffsetSec).toBeCloseTo(-12.25, 9);
    expect(a.constantOffset).toBe(true);
    expect(a.sampleGapMs).toBe(250);
    // recordingTime = referenceTime + alignOffsetSec
    expect(recordingTimeForReference(20, a)).toBeCloseTo(20 + a.alignOffsetSec, 9);
  });

  it('handles a sample taken after the start and slowed playback', () => {
    const a = alignmentFromCapture({ referenceMediaTimeAtStart: 30, referenceTimeSampledAtPerfMs: 10_400, recorderStartPerfMs: 10_000, playbackRate: 0.5 });
    expect(a.referenceTimeAtStartSec).toBeCloseTo(29.8, 9);
    expect(a.constantOffset).toBe(false);
    expect(recordingTimeForReference(31.8, a)).toBeCloseTo(4, 9); // 2 reference s at half speed
    expect(referenceTimeForRecording(4, a)).toBeCloseTo(31.8, 9);
  });

  it('a paused reference does not advance', () => {
    const a = alignmentFromCapture({ referenceMediaTimeAtStart: 7, referenceTimeSampledAtPerfMs: 0, recorderStartPerfMs: 3000, playbackRate: 1, playing: false });
    expect(a.alignOffsetSec).toBe(-7);
    expect(a.constantOffset).toBe(true);
    expect(recordingTimeForReference(9, a)).toBe(0);
  });

  it('never yields a reference time before 0 and validates input', () => {
    expect(alignmentFromCapture({ referenceMediaTimeAtStart: 0.05, referenceTimeSampledAtPerfMs: 1000, recorderStartPerfMs: 900, playbackRate: 1 }).referenceTimeAtStartSec).toBe(0);
    expect(() => alignmentFromCapture({ referenceMediaTimeAtStart: Number.NaN, referenceTimeSampledAtPerfMs: 0, recorderStartPerfMs: 0, playbackRate: 1 })).toThrow(RangeError);
    expect(() => alignmentFromCapture({ referenceMediaTimeAtStart: 1, referenceTimeSampledAtPerfMs: 0, recorderStartPerfMs: 0, playbackRate: -1 })).toThrow(RangeError);
  });
});

describe('chooseAlignment', () => {
  it('uses a confident, nearby audio estimate', () => {
    expect(chooseAlignment(-12.25, { offsetSec: -12.1, confidence: 0.8 })).toEqual({ alignOffsetSec: -12.1, alignOrigin: 'auto' });
  });
  it('keeps the capture value otherwise, and says why', () => {
    expect(chooseAlignment(-12.25, null).rejected).toBe('no-estimate');
    expect(chooseAlignment(-12.25, { offsetSec: null, confidence: 0 }).rejected).toBe('no-estimate');
    expect(chooseAlignment(-12.25, { offsetSec: -12.1, confidence: 0.2 })).toEqual({ alignOffsetSec: -12.25, alignOrigin: 'capture', rejected: 'low-confidence' });
    expect(chooseAlignment(-12.25, { offsetSec: -14.25, confidence: 0.9 }).rejected).toBe('too-far');
  });
});
