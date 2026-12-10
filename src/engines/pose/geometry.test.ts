import { describe, expect, it } from 'vitest';
import { boxFromLandmarks, boxIou, majorJointScore, packLandmarks, packWorld } from './geometry';
import { LANDMARK_COUNT, LM, LM_STRIDE } from './types';

describe('geometry', () => {
  it('packs landmark objects, clamps visibility and zero-fills missing points', () => {
    const lm = packLandmarks([{ x: 0.5, y: 0.25, z: -0.1, visibility: 1.4 }, { x: NaN, y: 1, z: 0 }]);
    expect(lm.length).toBe(LANDMARK_COUNT * LM_STRIDE);
    expect(Array.from(lm.subarray(0, 4))).toEqual([0.5, 0.25, expect.closeTo(-0.1, 6), 1]);
    expect(Array.from(lm.subarray(4, 8))).toEqual([0, 1, 0, 0]);
    expect(lm[LM_STRIDE * 32]).toBe(0);
    expect(packWorld([{ x: 1, y: 2, z: 3 }]).subarray(0, 3)).toEqual(new Float32Array([1, 2, 3]));
  });

  it('boxes only visible landmarks, clamped to the frame', () => {
    const lm = new Float32Array(LANDMARK_COUNT * LM_STRIDE);
    const set = (i: number, x: number, y: number, v: number) => lm.set([x, y, 0, v], i * LM_STRIDE);
    set(0, 0.2, 0.1, 0.9);
    set(1, 0.6, 0.8, 0.9);
    set(2, 1.3, -0.2, 0.9); // off-frame but visible -> clamped
    set(3, 0.0, 0.99, 0.1); // invisible -> ignored
    const box = boxFromLandmarks(lm);
    expect(box[0]).toBeCloseTo(0.2);
    expect(box[1]).toBeCloseTo(0);
    expect(box[0] + box[2]).toBeCloseTo(1);
    expect(box[1] + box[3]).toBeCloseTo(0.8);
  });

  it('falls back to all landmarks when fewer than two are visible', () => {
    const lm = new Float32Array(LANDMARK_COUNT * LM_STRIDE);
    lm.set([0.4, 0.4, 0, 0.1], 0);
    lm.set([0.6, 0.7, 0, 0.1], LM_STRIDE);
    // the other 31 points sit at (0,0) with visibility 0, so the fallback box spans from the origin
    const box = boxFromLandmarks(lm);
    expect(box[2]).toBeCloseTo(0.6);
    expect(box[3]).toBeCloseTo(0.7);
  });

  it('scores the 12 major joints', () => {
    const lm = new Float32Array(LANDMARK_COUNT * LM_STRIDE);
    lm[LM.LEFT_SHOULDER * LM_STRIDE + 3] = 1;
    lm[LM.NOSE * LM_STRIDE + 3] = 1; // not a major joint
    expect(majorJointScore(lm)).toBeCloseTo(1 / 12);
  });

  it('computes IoU', () => {
    expect(boxIou([0, 0, 1, 1], [0, 0, 1, 1])).toBeCloseTo(1);
    expect(boxIou([0, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5])).toBe(0);
    expect(boxIou([0, 0, 0.5, 1], [0.25, 0, 0.5, 1])).toBeCloseTo(1 / 3);
    expect(boxIou([0, 0, 0, 0], [0, 0, 0, 0])).toBe(0);
  });
});
