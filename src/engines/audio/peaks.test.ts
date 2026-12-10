import { describe, expect, it } from 'vitest';

import { computePeaks, mixToMono, peaksForColumns } from './peaks';

/** Straightforward reference implementation: one bucket per `sampleRate / pps` samples. */
function naivePeaks(mono: Float32Array, sampleRate: number, pps: number): { min: number[]; max: number[] } {
  const count = Math.ceil((mono.length * pps) / sampleRate - 1e-9);
  const min: number[] = [];
  const max: number[] = [];
  for (let b = 0; b < count; b++) {
    const start = Math.floor((b * sampleRate) / pps);
    const end = Math.min(mono.length, Math.floor(((b + 1) * sampleRate) / pps));
    const slice = Array.from(mono.subarray(start, Math.max(end, start + 1)));
    min.push(Math.fround(Math.min(...slice)));
    max.push(Math.fround(Math.max(...slice)));
  }
  return { min, max };
}

describe('mixToMono', () => {
  it('returns an empty array for no channels', () => {
    expect(mixToMono([])).toEqual(new Float32Array(0));
  });

  it('returns the single channel itself (no copy)', () => {
    const channel = new Float32Array([0.1, -0.2, 0.3]);
    expect(mixToMono([channel])).toBe(channel);
  });

  it('averages channels', () => {
    const left = new Float32Array([1, 0.5, -1, 0]);
    const right = new Float32Array([-1, 0.5, 0, 0.25]);
    expect(Array.from(mixToMono([left, right]))).toEqual([0, 0.5, -0.5, 0.125]);
  });

  it('zero-pads shorter channels', () => {
    const mono = mixToMono([new Float32Array([1, 1, 1]), new Float32Array([1]), new Float32Array([1, 1])]);
    expect(Array.from(mono)).toEqual([1, Math.fround(2 / 3), Math.fround(1 / 3)]);
  });

  it('handles channels longer than one processing block', () => {
    const length = 700_001;
    const left = new Float32Array(length).map((_, i) => Math.sin(i * 0.001));
    const right = new Float32Array(length).map((_, i) => Math.cos(i * 0.001));
    const mono = mixToMono([left, right]);
    expect(mono.length).toBe(length);
    for (const i of [0, 262_143, 262_144, 524_288, length - 1]) {
      expect(mono[i]).toBeCloseTo((left[i]! + right[i]!) / 2, 6);
    }
  });
});

describe('computePeaks', () => {
  it('gives min/max per bucket of a known signal', () => {
    // 10 samples at 10 Hz, 2 peaks per second → buckets of 5 samples.
    const mono = new Float32Array([0, 0.5, -0.25, 1, 0, -1, 0.2, 0.3, 0.1, 0]);
    const peaks = computePeaks(mono, 10, 2);
    expect(peaks.peaksPerSecond).toBe(2);
    expect(peaks.durationSec).toBe(1);
    expect(Array.from(peaks.min)).toEqual([-0.25, -1]);
    expect(Array.from(peaks.max)).toEqual([1, Math.fround(0.3)]);
  });

  it('has ceil(duration * peaksPerSecond) buckets, the last one partial', () => {
    const sampleRate = 44100;
    for (const length of [0, 1, 440, 441, 442, 44100, 44101, 99_999]) {
      const peaks = computePeaks(new Float32Array(length), sampleRate);
      expect(peaks.min.length).toBe(Math.ceil((length * 100) / sampleRate));
      expect(peaks.max.length).toBe(peaks.min.length);
      expect(peaks.durationSec).toBe(length / sampleRate);
    }
  });

  it('matches a naive implementation on odd lengths and non-integer bucket sizes', () => {
    let seed = 1;
    const random = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (const [length, sampleRate, pps] of [
      [1001, 1000, 3],
      [12_345, 44100, 100],
      [48_000 * 3 + 17, 48000, 75],
      [300_001, 22050, 100],
    ] as const) {
      const mono = new Float32Array(length).map(() => random() * 2 - 1);
      const peaks = computePeaks(mono, sampleRate, pps);
      const expected = naivePeaks(mono, sampleRate, pps);
      expect(Array.from(peaks.min)).toEqual(expected.min);
      expect(Array.from(peaks.max)).toEqual(expected.max);
    }
  });

  it('reflects a sine wave amplitude in every full bucket', () => {
    const sampleRate = 8000;
    const mono = new Float32Array(sampleRate).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    const peaks = computePeaks(mono, sampleRate, 50); // 160 samples = 8.8 periods per bucket
    for (let b = 0; b < peaks.min.length; b++) {
      expect(peaks.max[b]).toBeGreaterThan(0.49);
      expect(peaks.min[b]).toBeLessThan(-0.49);
    }
  });

  it('works when there are fewer samples than buckets', () => {
    const peaks = computePeaks(new Float32Array([0.5, -0.5]), 4, 10); // 0.5 s → 5 buckets
    expect(peaks.min.length).toBe(5);
    expect(Array.from(peaks.max)).toEqual([0.5, 0.5, 0.5, -0.5, -0.5]);
  });

  it('skips NaN samples and draws NaN-only buckets as silence', () => {
    const peaks = computePeaks(new Float32Array([Number.NaN, 0.5, Number.NaN, Number.NaN]), 4, 2);
    expect(Array.from(peaks.min)).toEqual([0.5, 0]);
    expect(Array.from(peaks.max)).toEqual([0.5, 0]);
  });

  it('rejects invalid rates', () => {
    expect(() => computePeaks(new Float32Array(4), 0)).toThrow(RangeError);
    expect(() => computePeaks(new Float32Array(4), 44100, 0)).toThrow(RangeError);
    expect(() => computePeaks(new Float32Array(4), 44100, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('peaksForColumns', () => {
  // 1 s at 10 buckets per second.
  const peaks = {
    peaksPerSecond: 10,
    durationSec: 1,
    min: Float32Array.from([-0.1, -0.2, -0.3, -0.4, -0.5, -0.6, -0.7, -0.8, -0.9, -1]),
    max: Float32Array.from([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]),
  };

  it('aggregates min of mins / max of maxes when zoomed out', () => {
    const columns = peaksForColumns(peaks, 0, 1, 2);
    expect(Array.from(columns.min)).toEqual([-0.5, -1].map(Math.fround));
    expect(Array.from(columns.max)).toEqual([0.5, 1].map(Math.fround));
  });

  it('repeats the bucket under each column when zoomed in', () => {
    const columns = peaksForColumns(peaks, 0.2, 0.3, 4);
    expect(Array.from(columns.max)).toEqual([0.3, 0.3, 0.3, 0.3].map(Math.fround));
  });

  it('leaves columns outside the audio at 0', () => {
    const columns = peaksForColumns(peaks, -0.5, 1.5, 4);
    expect(Array.from(columns.max)).toEqual([0, 0.5, 1, 0].map(Math.fround));
    expect(Array.from(columns.min)).toEqual([0, -0.5, -1, 0].map(Math.fround));
  });

  it('returns empty columns for an empty range or no audio', () => {
    expect(peaksForColumns(peaks, 0.5, 0.5, 10).max).toEqual(new Float32Array(10));
    expect(peaksForColumns({ ...peaks, min: new Float32Array(0), max: new Float32Array(0) }, 0, 1, 3).max).toEqual(
      new Float32Array(3),
    );
    expect(peaksForColumns(peaks, 0, 1, 0).max.length).toBe(0);
  });
});
