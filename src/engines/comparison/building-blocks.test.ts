import { describe, expect, it } from 'vitest';
import { LANDMARK_COUNT, LM, LM_STRIDE } from '@/engines/pose/types';
import type { PoseSequence } from '@/engines/pose/types';
import { beatsFromCounter, dtw, estimateLag, normalizeFrame, resampleSequence } from './index';
import { buildWindows } from './timing';
import { makeDancer } from './testing/synthetic-dancer';

const FRAME = LANDMARK_COUNT * LM_STRIDE;

/** x, y of landmark `j` in frame `f`. */
function point(seq: PoseSequence, f: number, j: number): [number, number] {
  return [seq.landmarks[f * FRAME + j * LM_STRIDE]!, seq.landmarks[f * FRAME + j * LM_STRIDE + 1]!];
}

describe('normalizeFrame', () => {
  it('is independent of position in the picture, camera distance and frame aspect', () => {
    const a = makeDancer({ durationSec: 1 });
    const b = makeDancer({ durationSec: 1, scale: 0.5, offsetX: 0.2, offsetY: -0.1, aspect: 4 / 3 });
    for (const f of [0, 7, 19]) {
      const na = normalizeFrame(a, f);
      const nb = normalizeFrame(b, f);
      expect(na.valid).toBe(true);
      expect(nb.valid).toBe(true);
      for (let i = 0; i < na.points.length; i += 1) expect(nb.points[i]!).toBeCloseTo(na.points[i]!, 4);
      // Unit = torso length: shoulder centre sits one unit from the hip centre.
      const sx = (na.points[LM.LEFT_SHOULDER * 2]! + na.points[LM.RIGHT_SHOULDER * 2]!) / 2;
      const sy = (na.points[LM.LEFT_SHOULDER * 2 + 1]! + na.points[LM.RIGHT_SHOULDER * 2 + 1]!) / 2;
      expect(Math.hypot(sx, sy)).toBeCloseTo(1, 5);
      expect(nb.scale).toBeCloseTo(na.scale * 0.5, 5);
    }
  });

  it('mirror flips x and swaps left/right, so a mirrored performance normalises like the original', () => {
    const original = makeDancer({ durationSec: 1 });
    const mirrored = makeDancer({ durationSec: 1, mirror: true });
    const n0 = normalizeFrame(original, 10);
    const n1 = normalizeFrame(mirrored, 10, { mirror: true });
    for (let i = 0; i < n0.points.length; i += 1) expect(n1.points[i]!).toBeCloseTo(n0.points[i]!, 4);
    const plain = normalizeFrame(mirrored, 10);
    // Without unmirroring, the left wrist sits where the original's right wrist is, flipped.
    expect(plain.points[LM.LEFT_WRIST * 2]!).toBeCloseTo(-n0.points[LM.RIGHT_WRIST * 2]!, 4);
    expect(plain.points[LM.LEFT_WRIST * 2 + 1]!).toBeCloseTo(n0.points[LM.RIGHT_WRIST * 2 + 1]!, 4);
  });

  it('is invalid without a detection, without trusted hips, or out of range', () => {
    const seq = makeDancer({
      durationSec: 1,
      detected: (f) => f !== 3,
      visibility: (j, _t, f) => (f === 5 && j === LM.LEFT_HIP ? 0.2 : undefined),
    });
    expect(normalizeFrame(seq, 3).valid).toBe(false);
    expect(normalizeFrame(seq, 3).scale).toBe(0);
    expect(normalizeFrame(seq, 5).valid).toBe(false);
    expect(normalizeFrame(seq, 5, { minVisibility: 0.1 }).valid).toBe(true);
    expect(normalizeFrame(seq, 6).valid).toBe(true);
    expect(normalizeFrame(seq, -1).valid).toBe(false);
    expect(normalizeFrame(seq, 999).valid).toBe(false);
    expect(normalizeFrame(seq, 1.5).valid).toBe(false);
  });
});

describe('resampleSequence', () => {
  it('reproduces the source at its own rate', () => {
    const seq = makeDancer({ durationSec: 2, fps: 20 });
    const out = resampleSequence(seq, 0, 2, 20);
    expect(out.times.length).toBe(41);
    expect(out.sampleFps).toBe(20);
    for (let i = 0; i < seq.landmarks.length; i += 1) expect(out.landmarks[i]!).toBeCloseTo(seq.landmarks[i]!, 5);
  });

  it('interpolates linearly between detected frames and keeps the lower visibility', () => {
    const seq = makeDancer({ durationSec: 1, fps: 10, visibility: (_j, _t, f) => (f === 4 ? 0.6 : 0.9) });
    const out = resampleSequence(seq, 0.35, 0.45, 20); // 0.35 (between 3 and 4) and 0.40 (frame 4)
    const [x3, y3] = point(seq, 3, LM.LEFT_WRIST);
    const [x4, y4] = point(seq, 4, LM.LEFT_WRIST);
    const [x, y] = point(out, 0, LM.LEFT_WRIST);
    expect(x).toBeCloseTo((x3 + x4) / 2, 4);
    expect(y).toBeCloseTo((y3 + y4) / 2, 4);
    expect(out.landmarks[LM.LEFT_WRIST * LM_STRIDE + 3]).toBeCloseTo(0.6, 5);
    expect(out.detected[0]).toBe(1);
  });

  it('does not bridge gaps longer than 0.4 s, and leaves the outside undetected', () => {
    const seq = makeDancer({ durationSec: 3, fps: 10, detected: (_f, t) => t < 1 || t > 1.6 });
    const out = resampleSequence(seq, -1, 4, 10);
    const at = (t: number): number => out.detected[Math.round((t + 1) * 10)]!;
    expect(at(-0.5)).toBe(0);
    expect(at(0.5)).toBe(1);
    expect(at(1.3)).toBe(0);
    expect(at(2)).toBe(1);
    expect(at(3.5)).toBe(0);
    // Detected neighbours 0.9 s and 1.3 s: a 0.4 s gap is bridged.
    const short = makeDancer({ durationSec: 3, fps: 10, detected: (_f, t) => t < 0.95 || t > 1.25 });
    expect(resampleSequence(short, 1.1, 1.1, 10).detected[0]).toBe(1);
  });

  it('handles empty input', () => {
    const empty = makeDancer({ durationSec: 1, detected: () => false });
    expect(resampleSequence(empty, 0, 1, 10).detected.every((d) => d === 0)).toBe(true);
    expect(resampleSequence(empty, 1, 0, 10).times.length).toBe(0);
  });
});

describe('dtw', () => {
  const series = (n: number, shift = 0): number[] =>
    Array.from({ length: n }, (_, i) => Math.sin((i - shift) / 3) + 0.3 * Math.sin((i - shift) / 1.3));

  it('identical series align on the diagonal at zero cost', () => {
    const a = series(40);
    const { path, meanCost } = dtw(40, 40, (i, j) => Math.abs(a[i]! - a[j]!), 5);
    expect(meanCost).toBe(0);
    expect(path).toEqual(Array.from({ length: 40 }, (_, i) => [i, i]));
  });

  it('recovers a shift inside the band and respects the band', () => {
    const a = series(60);
    const b = series(60, 3); // b[j] = a[j − 3]
    const { path } = dtw(60, 60, (i, j) => Math.abs(a[i]! - b[j]!), 5);
    expect(path[0]).toEqual([0, 0]);
    expect(path[path.length - 1]).toEqual([59, 59]);
    const middle = path.filter(([i]) => i > 10 && i < 50);
    expect(middle.every(([i, j]) => j - i === 3)).toBe(true);
    const narrow = dtw(60, 60, (i, j) => Math.abs(a[i]! - b[j]!), 1).path;
    expect(narrow.every(([i, j]) => Math.abs(i - j) <= 1)).toBe(true);
    for (let k = 1; k < path.length; k += 1) {
      const [i0, j0] = path[k - 1]!;
      const [i1, j1] = path[k]!;
      expect(i1 - i0 >= 0 && j1 - j0 >= 0 && i1 - i0 + j1 - j0 >= 1 && i1 - i0 <= 1 && j1 - j0 <= 1).toBe(true);
    }
  });

  it('a step penalty keeps the path on the diagonal unless leaving it pays', () => {
    const a = series(30);
    const b = a.map((v, i) => (i === 15 ? v + 0.05 : v));
    const free = dtw(30, 30, (i, j) => Math.abs(a[i]! - b[j]!), 3);
    const penalised = dtw(30, 30, (i, j) => Math.abs(a[i]! - b[j]!), 3, { stepPenalty: 1 });
    expect(penalised.path).toEqual(Array.from({ length: 30 }, (_, i) => [i, i]));
    expect(penalised.meanCost).toBeGreaterThanOrEqual(free.meanCost);
  });

  it('handles different lengths, empty input and broken costs deterministically', () => {
    const { path } = dtw(5, 9, () => 1, 0);
    expect(path[0]).toEqual([0, 0]);
    expect(path[path.length - 1]).toEqual([4, 8]);
    expect(Number.isNaN(dtw(0, 4, () => 0, 2).meanCost)).toBe(true);
    expect(dtw(0, 4, () => 0, 2).path).toEqual([]);
    const broken = dtw(6, 6, (i, j) => (i === 2 && j === 2 ? Number.NaN : Math.abs(i - j)), 2);
    expect(broken.path[0]).toEqual([0, 0]);
    expect(broken.path[broken.path.length - 1]).toEqual([5, 5]);
    expect(dtw(20, 20, (i, j) => Math.abs(Math.sin(i) - Math.cos(j)), 4)).toEqual(
      dtw(20, 20, (i, j) => Math.abs(Math.sin(i) - Math.cos(j)), 4),
    );
  });
});

describe('estimateLag', () => {
  const reference = makeDancer({ durationSec: 8 });

  it('measures a 0.5 s delay, also across frame rates and with noise', () => {
    const late = estimateLag(reference, makeDancer({ durationSec: 8, delaySec: 0.5 }), { maxLagSec: 1 });
    expect(late.lagSec).not.toBeNull();
    expect(Math.abs(late.lagSec! - 0.5)).toBeLessThan(0.02);
    expect(late.confidence).toBeGreaterThan(0.8);
    const mixed = estimateLag(
      makeDancer({ durationSec: 8, noiseSigma: 0.006, seed: 1 }),
      makeDancer({ durationSec: 8, fps: 15, delaySec: -0.3, noiseSigma: 0.006, seed: 2 }),
      { maxLagSec: 1 },
    );
    expect(Math.abs(mixed.lagSec! + 0.3)).toBeLessThan(0.03);
  });

  it('returns null when nothing moves, when the lag is outside the range, or the overlap is too short', () => {
    const still = makeDancer({ durationSec: 8, timeWarp: () => 1 });
    expect(estimateLag(still, still, { maxLagSec: 1 })).toEqual({ lagSec: null, confidence: 0 });
    expect(estimateLag(reference, makeDancer({ durationSec: 8, delaySec: 1.5 }), { maxLagSec: 0.6 }).lagSec).toBeNull();
    expect(estimateLag(reference, makeDancer({ durationSec: 0.5 }), { maxLagSec: 0.6 }).lagSec).toBeNull();
  });

  it('can compare against the mirror image', () => {
    const mirrored = makeDancer({ durationSec: 8, mirror: true, delaySec: 0.2 });
    const told = estimateLag(reference, mirrored, { maxLagSec: 1, mirrorB: true });
    expect(Math.abs(told.lagSec! - 0.2)).toBeLessThan(0.02);
  });
});

describe('timing windows and counts', () => {
  it('derives beat times from a count labeller', () => {
    const countAt = (t: number) => (t < 0.3 ? null : { count: (Math.floor((t - 0.3) / 0.6) % 8) + 1, phrase: 1 });
    const beats = beatsFromCounter(countAt, 0, 3);
    expect(beats).toHaveLength(5);
    beats.forEach((b, i) => expect(b).toBeCloseTo(0.3 + 0.6 * i, 2));
  });

  it('builds fixed windows without beats and 4-beat windows with them', () => {
    expect(buildWindows(0, 5)).toEqual([
      { startSec: 0, endSec: 2 },
      { startSec: 1, endSec: 3 },
      { startSec: 2, endSec: 4 },
      { startSec: 3, endSec: 5 },
    ]);
    const beats = Array.from({ length: 9 }, (_, i) => 1 + i * 0.5);
    expect(buildWindows(0, 6, beats)).toEqual([
      { startSec: 0, endSec: 1 },
      { startSec: 1, endSec: 3 },
      { startSec: 3, endSec: 5 },
      { startSec: 5, endSec: 6 },
    ]);
    expect(buildWindows(2, 2)).toEqual([]);
  });
});
