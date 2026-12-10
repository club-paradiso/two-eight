import { describe, expect, it } from 'vitest';
import { LandmarkSmoother, OneEuroFilter } from './smoothing';
import { fakeDetection } from './test-helpers';

describe('OneEuroFilter', () => {
  it('reduces jitter on a still signal', () => {
    const f = new OneEuroFilter();
    let maxDev = 0;
    for (let i = 0; i < 200; i += 1) {
      const noisy = 0.5 + (i % 2 === 0 ? 0.01 : -0.01);
      const out = f.filter(noisy, i / 30);
      if (i > 20) maxDev = Math.max(maxDev, Math.abs(out - 0.5));
    }
    expect(maxDev).toBeLessThan(0.006);
  });

  it('follows fast motion with little lag', () => {
    const f = new OneEuroFilter();
    let out = 0;
    for (let i = 0; i <= 30; i += 1) out = f.filter(i / 30, i / 30); // 1 frame-width per second
    expect(Math.abs(out - 1)).toBeLessThan(0.06);
  });

  it('restarts on non-increasing time', () => {
    const f = new OneEuroFilter();
    f.filter(0, 1);
    f.filter(0.1, 1.1);
    expect(f.filter(0.9, 0.5)).toBe(0.9);
  });
});

describe('LandmarkSmoother', () => {
  it('passes the first frame through and smooths the next', () => {
    const s = new LandmarkSmoother();
    const a = fakeDetection([0.3, 0.1, 0.3, 0.8]);
    const b = fakeDetection([0.32, 0.1, 0.3, 0.8]);
    expect(s.smooth(a, 0)).toBe(a);
    const out = s.smooth(b, 33)!;
    expect(out.landmarks[0]).toBeGreaterThan(a.landmarks[0]!);
    expect(out.landmarks[0]).toBeLessThan(b.landmarks[0]!);
    expect(out.landmarks[3]).toBe(b.landmarks[3]); // visibility untouched
    expect(out.world).not.toBeNull();
  });

  it('restarts after a dropout or a long gap instead of gliding', () => {
    const s = new LandmarkSmoother({ resetAfterMs: 500 });
    const a = fakeDetection([0.1, 0.1, 0.3, 0.8]);
    const b = fakeDetection([0.6, 0.1, 0.3, 0.8]);
    s.smooth(a, 0);
    expect(s.smooth(null, 33)).toBeNull();
    expect(s.smooth(b, 66)).toBe(b);
    s.smooth(a, 100);
    expect(s.smooth(b, 900)).toBe(b);
  });
});
