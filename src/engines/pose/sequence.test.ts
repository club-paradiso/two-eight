import { describe, expect, it } from 'vitest';
import { PoseSequenceBuilder, detectedRatio, slicePoseSequence, validatePoseSequence } from './sequence';
import { fakeDetection } from './test-helpers';
import { LANDMARK_COUNT, LM_STRIDE, WORLD_STRIDE } from './types';

const meta = { aspect: 16 / 9, mirrored: false, model: 'pose_landmarker_lite', sampleFps: 10 };

describe('PoseSequenceBuilder', () => {
  it('grows, keeps zeros for missing frames and finalises to exact-size arrays', () => {
    const b = new PoseSequenceBuilder(2);
    const det = fakeDetection([0.3, 0.1, 0.3, 0.8]);
    for (let i = 0; i < 5; i += 1) b.append(i / 10, i === 2 ? null : det);
    const seq = b.finalize(meta);
    expect(seq.times.length).toBe(5);
    expect(seq.landmarks.length).toBe(5 * LANDMARK_COUNT * LM_STRIDE);
    expect(seq.landmarks.buffer.byteLength).toBe(seq.landmarks.byteLength);
    expect(seq.world!.length).toBe(5 * LANDMARK_COUNT * WORLD_STRIDE);
    expect(Array.from(seq.detected)).toEqual([1, 1, 0, 1, 1]);
    const f2 = seq.landmarks.subarray(2 * 132, 3 * 132);
    expect(f2.every((v) => v === 0)).toBe(true);
    expect(seq.landmarks[3 * 132]).toBeCloseTo(det.landmarks[0]!);
    expect(detectedRatio(seq)).toBeCloseTo(0.8);
    expect(validatePoseSequence(seq)).toBeNull();
  });

  it('world is null when no frame had world landmarks', () => {
    const b = new PoseSequenceBuilder();
    b.append(0, fakeDetection([0, 0, 1, 1], 0.9, false));
    b.append(0.1, null);
    expect(b.finalize(meta).world).toBeNull();
  });

  it('rejects decreasing times', () => {
    const b = new PoseSequenceBuilder();
    b.append(1, null);
    expect(() => b.append(0.5, null)).toThrow(RangeError);
  });

  it('slices by time range', () => {
    const b = new PoseSequenceBuilder();
    for (let i = 0; i < 20; i += 1) b.append(i / 10, fakeDetection([0, 0, 0.5, 0.5]));
    const seq = b.finalize(meta);
    const part = slicePoseSequence(seq, 0.5, 1.0);
    expect(Array.from(part.times).map((t) => Math.round(t * 10))).toEqual([5, 6, 7, 8, 9]);
    expect(part.landmarks.length).toBe(5 * 132);
    expect(validatePoseSequence(part)).toBeNull();
  });

  it('validation catches inconsistent records', () => {
    const seq = new PoseSequenceBuilder().finalize(meta);
    expect(validatePoseSequence(seq)).toBeNull();
    expect(validatePoseSequence({ ...seq, detected: new Uint8Array(3) })).toMatch(/detected/);
    expect(validatePoseSequence({ ...seq, times: [0] })).toMatch(/times/);
    expect(validatePoseSequence(null)).not.toBeNull();
  });
});
