import { describe, expect, it } from 'vitest';

import { autocorrelation, Fft } from './fft';
import { decimate } from './resample';
import { accumulateBandPowers } from './spectral';
import { createRng } from './test-signals';

function naiveDft(re: number[], im: number[]): { re: number[]; im: number[] } {
  const n = re.length;
  const outRe: number[] = [];
  const outIm: number[] = [];
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      sr += re[t]! * Math.cos(a) - im[t]! * Math.sin(a);
      si += re[t]! * Math.sin(a) + im[t]! * Math.cos(a);
    }
    outRe.push(sr);
    outIm.push(si);
  }
  return { re: outRe, im: outIm };
}

describe('Fft', () => {
  it('matches a naive DFT and inverts', () => {
    const rng = createRng(4);
    for (const size of [2, 8, 64, 512]) {
      const re = Array.from({ length: size }, () => rng() * 2 - 1);
      const im = Array.from({ length: size }, () => rng() * 2 - 1);
      const fft = new Fft(size);
      const r = Float64Array.from(re);
      const i = Float64Array.from(im);
      fft.forward(r, i);
      const expected = naiveDft(re, im);
      for (let k = 0; k < size; k++) {
        expect(r[k]).toBeCloseTo(expected.re[k]!, 8);
        expect(i[k]).toBeCloseTo(expected.im[k]!, 8);
      }
      fft.inverse(r, i);
      for (let k = 0; k < size; k++) {
        expect(r[k]).toBeCloseTo(re[k]!, 10);
        expect(i[k]).toBeCloseTo(im[k]!, 10);
      }
    }
  });

  it('rejects sizes that are not powers of two', () => {
    expect(() => new Fft(12)).toThrow(RangeError);
  });
});

describe('autocorrelation', () => {
  it('equals the normalised, unbiased, mean-removed ACF computed directly', () => {
    const rng = createRng(9);
    const signal = Array.from({ length: 300 }, () => rng());
    const start = 20;
    const end = 260;
    const maxLag = 100;
    const acf = autocorrelation(signal, start, end, maxLag);
    const n = end - start;
    const slice = signal.slice(start, end);
    const mean = slice.reduce((a, b) => a + b, 0) / n;
    const x = slice.map((v) => v - mean);
    const r0 = x.reduce((a, v) => a + v * v, 0) / n;
    expect(acf[0]).toBeCloseTo(1, 12);
    for (let lag = 1; lag <= maxLag; lag++) {
      let sum = 0;
      for (let t = 0; t + lag < n; t++) sum += x[t]! * x[t + lag]!;
      expect(acf[lag]).toBeCloseTo(sum / (n - lag) / r0, 9);
    }
  });

  it('is zero for constant input', () => {
    expect(Array.from(autocorrelation(new Array(50).fill(3), 0, 50, 10))).toEqual(new Array(11).fill(0));
  });
});

describe('decimate', () => {
  function gainDb(sampleRate: number, factor: number, ratioOfOutputNyquist: number): number {
    const frequency = ratioOfOutputNyquist * (sampleRate / factor / 2);
    const input = new Float32Array(sampleRate).map((_, i) => Math.sin((2 * Math.PI * frequency * i) / sampleRate));
    const output = decimate(input, factor);
    let sum = 0;
    let count = 0;
    for (let i = 500; i < output.length - 500; i++) {
      sum += output[i]! * output[i]!;
      count++;
    }
    return 20 * Math.log10(Math.sqrt(sum / count) / Math.SQRT1_2);
  }

  it('keeps the band the analysis uses and suppresses aliases (as documented)', () => {
    for (const [rate, factor] of [
      [22050, 2],
      [44100, 4],
      [48000, 4],
      [96000, 9],
    ] as const) {
      expect(Math.abs(gainDb(rate, factor, 0.3))).toBeLessThan(0.1);
      expect(gainDb(rate, factor, 0.66)).toBeGreaterThan(-1.2);
      expect(gainDb(rate, factor, 0.76)).toBeLessThan(-2.5);
      expect(gainDb(rate, factor, 1.25)).toBeLessThan(-44);
      expect(gainDb(rate, factor, 1.5)).toBeLessThan(-55);
    }
  });

  it('returns the input for factor 1 and validates the factor', () => {
    const input = new Float32Array(10);
    expect(decimate(input, 1)).toBe(input);
    expect(() => decimate(input, 0)).toThrow(RangeError);
    expect(() => decimate(input, 1.5)).toThrow(RangeError);
    expect(decimate(new Float32Array(10), 3).length).toBe(4);
  });
});

describe('accumulateBandPowers (two real frames per complex FFT)', () => {
  it('separates the two spectra exactly', () => {
    const size = 64;
    const rng = createRng(2);
    const a = Array.from({ length: size }, () => rng() * 2 - 1);
    const b = Array.from({ length: size }, () => rng() * 2 - 1);
    const bandOfBin = new Uint16Array(size / 2 + 1).map((_, k) => Math.max(0, k - 1));
    const powerA = new Float64Array(size / 2);
    const powerB = new Float64Array(size / 2);
    const re = Float64Array.from(a);
    const im = Float64Array.from(b);
    new Fft(size).forward(re, im);
    accumulateBandPowers(re, im, bandOfBin, powerA, powerB);
    const zeros = new Array(size).fill(0);
    const specA = naiveDft(a, zeros);
    const specB = naiveDft(b, zeros);
    for (let k = 1; k <= size / 2; k++) {
      expect(powerA[k - 1]).toBeCloseTo(specA.re[k]! ** 2 + specA.im[k]! ** 2, 8);
      expect(powerB[k - 1]).toBeCloseTo(specB.re[k]! ** 2 + specB.im[k]! ** 2, 8);
    }
  });
});
