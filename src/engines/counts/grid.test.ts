import { describe, expect, it } from 'vitest';
import {
  addTempoChange,
  beatAtTime,
  countAtTime,
  countBlockRange,
  createGrid,
  gridFromDetection,
  gridLines,
  isValidGrid,
  phraseRanges,
  rotateCounts,
  scaleTempo,
  setCountAt,
  shiftGrid,
  snapToBeat,
  stepByCounts,
  tempoFromTaps,
  timeAtBeat,
} from './grid';

describe('count grid — single tempo', () => {
  const grid = createGrid(120, 2); // 0.5 s per beat, first "1" at 2.0 s

  it('maps time ↔ beat both ways', () => {
    expect(beatAtTime(grid, 2)).toBeCloseTo(0);
    expect(beatAtTime(grid, 6)).toBeCloseTo(8);
    expect(timeAtBeat(grid, 16)).toBeCloseTo(10);
    for (const t of [0, 1.37, 2, 9.99, 123.456]) {
      expect(timeAtBeat(grid, beatAtTime(grid, t))).toBeCloseTo(t, 9);
    }
  });

  it('labels counts 1–8 and alternates the two eights', () => {
    expect(countAtTime(grid, 2).count).toBe(1);
    expect(countAtTime(grid, 2.49).count).toBe(1);
    expect(countAtTime(grid, 2.5).count).toBe(2);
    expect(countAtTime(grid, 5.75).count).toBe(8);
    const second = countAtTime(grid, 6);
    expect(second.count).toBe(1);
    expect(second.phraseIndex).toBe(1);
    expect(second.pairRow).toBe(1);
    expect(countAtTime(grid, 10).pairRow).toBe(0);
  });

  it('treats time before the anchor as a pick-up (… 7, 8 | 1)', () => {
    expect(countAtTime(grid, 1.5).count).toBe(8);
    expect(countAtTime(grid, 1.0).count).toBe(7);
    expect(countAtTime(grid, 1.5).phraseIndex).toBe(-1);
  });

  it('is exact on beat boundaries despite floating point', () => {
    const awkward = createGrid(93, 0.37);
    for (let beat = 0; beat < 400; beat += 1) {
      const position = countAtTime(awkward, timeAtBeat(awkward, beat));
      expect(position.beatIndex).toBe(beat);
      expect(position.count).toBe((beat % 8) + 1);
      expect(position.phase).toBeLessThan(1e-4);
    }
  });

  it('steps by counts: forward to the next boundary, backward to the current then previous', () => {
    expect(stepByCounts(grid, 2.2, 1)).toBeCloseTo(2.5);
    expect(stepByCounts(grid, 2.5, 1)).toBeCloseTo(3.0);
    expect(stepByCounts(grid, 2.2, 8)).toBeCloseTo(6.0);
    expect(stepByCounts(grid, 2.9, -1)).toBeCloseTo(2.5); // back to the start of this count
    expect(stepByCounts(grid, 2.52, -1)).toBeCloseTo(2.0); // already at the start → previous count
    expect(stepByCounts(grid, 4.3, -4)).toBeCloseTo(2.5);
  });

  it('finds phrase-aligned blocks', () => {
    expect(countBlockRange(grid, 3.7, 8)).toMatchObject({ startSec: 2, endSec: 6 });
    const four = countBlockRange(grid, 4.6, 4);
    expect(four.startSec).toBeCloseTo(4);
    expect(four.endSec).toBeCloseTo(6);
  });

  it('snaps to beats and half beats', () => {
    expect(snapToBeat(grid, 2.74)).toBeCloseTo(2.5);
    expect(snapToBeat(grid, 2.76)).toBeCloseTo(3.0);
    expect(snapToBeat(grid, 2.7, 2)).toBeCloseTo(2.75);
  });

  it('thins grid lines musically when zoomed out', () => {
    const dense = gridLines(grid, 2, 10, 400);
    expect(dense.every).toBe(1);
    expect(dense.lines).toHaveLength(17);
    expect(dense.lines[0]).toMatchObject({ count: 1, isPhraseStart: true, isPairStart: true });
    expect(dense.lines[8]).toMatchObject({ count: 1, isPhraseStart: true, isPairStart: false });
    const sparse = gridLines(grid, 0, 600, 100);
    expect(sparse.every).toBeGreaterThanOrEqual(8);
    expect(sparse.lines.length).toBeLessThanOrEqual(101);
    expect(sparse.lines.every((line) => line.isPhraseStart)).toBe(true);
  });
});

describe('count grid — corrections', () => {
  const grid = createGrid(100, 1);

  it('half/double time keeps the anchor', () => {
    const doubled = scaleTempo(grid, 2);
    expect(doubled.segments[0]).toEqual({ startSec: 1, bpm: 200 });
    expect(countAtTime(doubled, 1).count).toBe(1);
  });

  it('shifts in time', () => {
    expect(countAtTime(shiftGrid(grid, 0.25), 1.25).count).toBe(1);
  });

  it('"this is count N" slides by less than a beat and relabels', () => {
    const t = 1 + 0.6 * 3 + 0.2; // a little after count 4
    const one = setCountAt(grid, t, 1);
    const at = countAtTime(one, t);
    expect(at.count).toBe(1);
    expect(at.phase).toBeLessThan(1e-6);
    expect(one.segments[0]!.bpm).toBe(100);
    const five = setCountAt(grid, t, 5);
    expect(countAtTime(five, t).count).toBe(5);
  });

  it('rotates labels without moving beats', () => {
    const rotated = rotateCounts(grid, 4);
    expect(countAtTime(rotated, 1).count).toBe(5);
    expect(beatAtTime(rotated, 3)).toBeCloseTo(beatAtTime(grid, 3));
    expect(rotateCounts(rotated, -5).countOffset).toBe(7);
  });
});

describe('count grid — tempo changes', () => {
  // 120 BPM for 16 beats (8 s), then 60 BPM.
  const grid = addTempoChange(createGrid(120, 0), 8.1, 60);

  it('snaps the change to a beat so counting stays continuous', () => {
    expect(grid.segments).toHaveLength(2);
    expect(grid.segments[1]!.startSec).toBeCloseTo(8);
    expect(countAtTime(grid, 7.9).count).toBe(8);
    expect(countAtTime(grid, 8).count).toBe(1);
    expect(countAtTime(grid, 9).count).toBe(2);
    expect(countAtTime(grid, 9).bpm).toBe(60);
  });

  it('round-trips across the boundary', () => {
    for (const t of [0.3, 7.99, 8, 8.01, 20.5]) {
      expect(timeAtBeat(grid, beatAtTime(grid, t))).toBeCloseTo(t, 9);
    }
    expect(beatAtTime(grid, 10)).toBeCloseTo(18);
  });

  it('validates segment order and BPM range', () => {
    expect(isValidGrid(grid)).toBe(true);
    expect(isValidGrid({ ...grid, segments: [] })).toBe(false);
    expect(isValidGrid({ ...grid, segments: [{ startSec: 2, bpm: 120 }, { startSec: 1, bpm: 120 }] })).toBe(false);
    expect(isValidGrid({ ...grid, segments: [{ startSec: 0, bpm: 5 }] })).toBe(false);
    expect(isValidGrid(null)).toBe(false);
  });
});

describe('tap tempo', () => {
  it('needs four taps', () => {
    expect(tempoFromTaps([0, 0.5, 1])).toBeNull();
  });

  it('recovers tempo from jittery taps better than naive interval averaging', () => {
    const jitter = [0.012, -0.02, 0.008, 0.015, -0.011, 0.004, -0.017, 0.019, -0.006, 0.01, -0.014, 0.003];
    const taps = jitter.map((j, i) => 3 + i * (60 / 128) + j);
    const estimate = tempoFromTaps(taps)!;
    expect(estimate.bpm).toBeGreaterThan(127);
    expect(estimate.bpm).toBeLessThan(129);
    expect(estimate.anchorSec).toBeCloseTo(3, 1);
    expect(estimate.jitterBeats).toBeLessThan(0.08);
  });

  it('rejects impossible tempos', () => {
    expect(tempoFromTaps([0, 0.01, 0.02, 0.03])).toBeNull();
    expect(tempoFromTaps([5, 4, 3, 2])).toBeNull();
  });
});

describe('grid from automatic detection', () => {
  it('refits a stable tempo against all beats', () => {
    const trueBpm = 123.4;
    const beats = Array.from({ length: 200 }, (_, i) => 0.42 + (i * 60) / trueBpm + (i % 2 === 0 ? 0.004 : -0.004));
    const grid = gridFromDetection({ beats, bpm: 123, tempoSegments: [{ startSec: 0, bpm: 123 }] }, 2)!;
    expect(grid.segments).toHaveLength(1);
    expect(grid.segments[0]!.bpm).toBeCloseTo(trueBpm, 1);
    expect(grid.segments[0]!.startSec).toBeCloseTo(0.42 + (2 * 60) / trueBpm, 2);
    // After 3 minutes the proposed grid has drifted by well under a tenth of a beat.
    const drift = Math.abs(beatAtTime(grid, 180) - ((180 - grid.segments[0]!.startSec) * trueBpm) / 60);
    expect(drift).toBeLessThan(0.1);
  });

  it('keeps piecewise tempo instead of forcing one grid', () => {
    const first = Array.from({ length: 40 }, (_, i) => i * 0.6); // 100 BPM
    const second = Array.from({ length: 40 }, (_, i) => 24 + i * 0.5); // 120 BPM
    const grid = gridFromDetection({
      beats: [...first, ...second],
      bpm: 100,
      tempoSegments: [
        { startSec: 0, bpm: 100 },
        { startSec: 24.1, bpm: 120 },
      ],
    })!;
    expect(grid.segments).toHaveLength(2);
    expect(grid.segments[1]!.startSec).toBeCloseTo(24);
    expect(isValidGrid(grid)).toBe(true);
  });

  it('lands every count after a tempo change on a whole beat, even with a slightly wrong segment tempo', () => {
    const first = Array.from({ length: 40 }, (_, i) => i * 0.6); // 100 BPM, 40 beats → change at 24 s
    const second = Array.from({ length: 40 }, (_, i) => 24 + i * 0.5); // 120 BPM
    const grid = gridFromDetection({
      beats: [...first, ...second],
      bpm: 100,
      // The detector reports 100.4 BPM for the first part: 40 beats would no longer fit exactly.
      tempoSegments: [
        { startSec: 0, bpm: 100.4 },
        { startSec: 24.1, bpm: 120 },
      ],
    })!;
    // The junction beat (index 40) must be count 1 of the sixth eight, not a fraction of a beat off.
    expect(beatAtTime(grid, 24)).toBeCloseTo(40, 6);
    for (const t of [24.5, 26, 30.5]) expect(beatAtTime(grid, t) % 1).toBeCloseTo(0, 6);
    expect(countAtTime(grid, 24).count).toBe(1);
  });

  it('returns null without a tempo', () => {
    expect(gridFromDetection({ beats: [], bpm: null, tempoSegments: [] })).toBeNull();
    expect(gridFromDetection({ beats: [1, 2], bpm: 60, tempoSegments: [] })).toBeNull();
  });
});

describe('phrase ranges', () => {
  it('splits a range into two-eights', () => {
    const grid = createGrid(120, 1);
    const ranges = phraseRanges(grid, 0, 20, 2);
    expect(ranges[0]).toEqual({ startSec: 1, endSec: 9 });
    expect(ranges[1]).toEqual({ startSec: 9, endSec: 17 });
    expect(ranges[2]!.endSec).toBe(20);
  });
});
