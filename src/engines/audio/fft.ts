/**
 * Iterative radix-2 Cooley–Tukey FFT (complex, in place) with precomputed tables.
 * Plain TypeScript, no dependencies; fast enough for the few thousand 512-point transforms
 * per minute of audio this engine needs.
 *
 * Indexing note for this file and the other DSP kernels: `noUncheckedIndexedAccess` makes
 * every typed-array read `number | undefined`. Inside the numeric loops the indices are in
 * range by construction, so they use `!` instead of a per-sample runtime check.
 */

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

export class Fft {
  readonly size: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly reverse: Uint32Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size)) throw new RangeError(`Fft size must be a power of two, got ${size}`);
    this.size = size;

    const half = size >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    this.reverse = new Uint32Array(size);
    let bits = 0;
    while (1 << bits < size) bits++;
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.reverse[i] = r >>> 0;
    }
  }

  /** Forward transform, in place. `re` and `im` must both have length `size`. */
  forward(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    if (re.length !== n || im.length !== n) {
      throw new RangeError(`Fft.forward: expected buffers of length ${n}`);
    }
    const reverse = this.reverse;
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;

    for (let i = 0; i < n; i++) {
      const j = reverse[i]!;
      if (j > i) {
        const tr = re[i]!;
        re[i] = re[j]!;
        re[j] = tr;
        const ti = im[i]!;
        im[i] = im[j]!;
        im[j] = ti;
      }
    }

    for (let span = 2; span <= n; span <<= 1) {
      const half = span >> 1;
      const tableStep = n / span;
      for (let start = 0; start < n; start += span) {
        let t = 0;
        for (let k = 0; k < half; k++) {
          const wr = cosTable[t]!;
          const wi = sinTable[t]!;
          const a = start + k;
          const b = a + half;
          const br = re[b]!;
          const bi = im[b]!;
          const xr = br * wr - bi * wi;
          const xi = br * wi + bi * wr;
          const ar = re[a]!;
          const ai = im[a]!;
          re[b] = ar - xr;
          im[b] = ai - xi;
          re[a] = ar + xr;
          im[a] = ai + xi;
          t += tableStep;
        }
      }
    }
  }

  /** Inverse transform, in place, including the 1/size scaling. */
  inverse(re: Float64Array, im: Float64Array): void {
    // IFFT(x) = swap(FFT(swap(x))) / n
    this.forward(im, re);
    const scale = 1 / this.size;
    const n = this.size;
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! * scale;
      im[i] = im[i]! * scale;
    }
  }
}

/**
 * Normalised, unbiased autocorrelation of a real sequence for lags 0..maxLag (inclusive),
 * computed through the FFT (Wiener–Khinchin).
 *
 * - The mean is removed first.
 * - "Unbiased": each lag is divided by the number of products that went into it, so a
 *   perfectly periodic signal keeps peaks near 1 at long lags instead of tapering off.
 *   The price is more noise at lags close to the signal length — callers keep
 *   maxLag <= length / 2.
 * - r[0] === 1. Returns all zeros for a constant (or empty) input.
 */
export function autocorrelation(signal: ArrayLike<number>, start: number, end: number, maxLag: number): Float64Array {
  const n = Math.max(0, end - start);
  const lags = Math.max(0, Math.min(maxLag, n - 1));
  const result = new Float64Array(maxLag + 1);
  if (n < 2) return result;

  let mean = 0;
  for (let i = start; i < end; i++) mean += signal[i]!;
  mean /= n;

  const size = nextPowerOfTwo(n + lags + 1);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < n; i++) re[i] = signal[start + i]! - mean;

  const fft = new Fft(size);
  fft.forward(re, im);
  for (let i = 0; i < size; i++) {
    const a = re[i]!;
    const b = im[i]!;
    re[i] = a * a + b * b;
    im[i] = 0;
  }
  fft.inverse(re, im);

  const zeroLag = re[0]! / n;
  if (!(zeroLag > 1e-20)) return result;
  for (let lag = 0; lag <= lags; lag++) {
    result[lag] = re[lag]! / (n - lag) / zeroLag;
  }
  return result;
}
