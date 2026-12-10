/**
 * Audio offset between the reference track and a take recorded with the music playing out
 * loud.
 *
 * Both signals are reduced to an onset-strength envelope at a fixed rate (200 Hz: 5 ms
 * resolution, independent of the input sample rates), then cross-correlated over a bounded
 * range of lags with a normalised (Pearson) score per lag. Onsets survive what a phone
 * microphone does to music (room echo, level, EQ) far better than raw waveforms do.
 *
 * Convention matches SourceRecord.alignOffsetSec: recordingTime = referenceTime + offsetSec,
 * i.e. a sound at reference time t is heard in the take at t + offsetSec.
 *
 * Confidence is low when the best lag is weak or not clearly better than the runner-up
 * (strictly periodic music has many equally good lags: that is reported, not guessed).
 */

export const ENVELOPE_RATE = 200;

export interface AudioOffsetOptions {
  /** Search half-width around `expectedOffsetSec`. Default 2 s. */
  maxOffsetSec?: number;
  /** Centre of the search (e.g. the capture-time alignment). Default 0. */
  expectedOffsetSec?: number;
  /** Media time of `refMono[0]` when only a window of the reference was decoded. Default 0. */
  refStartSec?: number;
  /** Media time of `recMono[0]`. Default 0. */
  recStartSec?: number;
  /** Envelope rate in Hz. Default 200. */
  envelopeRate?: number;
  /** Minimum overlap as a fraction of the shorter signal. Default 0.5. */
  minOverlapRatio?: number;
}

export interface AudioOffsetResult {
  /** null when nothing could be measured (silence, no overlap). */
  offsetSec: number | null;
  /** 0..1. */
  confidence: number;
  /** Pearson correlation of the envelopes at the chosen lag. */
  correlation: number;
  /** Best correlation at a clearly different lag (the ambiguity measure). */
  runnerUp: number;
}

/* ------------------------------------------------------------------ */
/* Onset envelope                                                      */
/* ------------------------------------------------------------------ */

/**
 * Half-wave rectified log-energy flux of a pre-emphasised signal, one value per
 * 1/`envelopeRate` s. Level-independent: energies are scaled by the signal's mean energy.
 */
export function onsetEnvelope(samples: Float32Array, sampleRate: number, envelopeRate = ENVELOPE_RATE): Float32Array {
  if (!(sampleRate > 0) || !(envelopeRate > 0)) throw new RangeError('Rates must be positive.');
  const hop = sampleRate / envelopeRate;
  const frames = Math.floor(samples.length / hop);
  const energy = new Float64Array(frames);
  let previous = 0;
  let total = 0;
  for (let f = 0; f < frames; f++) {
    const from = Math.floor(f * hop);
    const to = Math.min(samples.length, Math.floor((f + 1) * hop));
    let acc = 0;
    for (let i = from; i < to; i++) {
      const x = samples[i]!;
      const emphasised = x - 0.97 * previous; // first-order high-pass: transients over sustained bass
      previous = x;
      acc += emphasised * emphasised;
    }
    const value = to > from ? acc / (to - from) : 0;
    energy[f] = value;
    total += value;
  }
  const envelope = new Float32Array(frames);
  const mean = frames > 0 ? total / frames : 0;
  if (!(mean > 0)) return envelope;
  // Compress relative to the mean so quiet passages and mic gain do not dominate.
  const scale = 10 / mean;
  let last = Math.log1p(energy[0]! * scale);
  for (let f = 1; f < frames; f++) {
    const current = Math.log1p(energy[f]! * scale);
    const rise = current - last;
    envelope[f] = rise > 0 ? rise : 0;
    last = current;
  }
  return envelope;
}

/* ------------------------------------------------------------------ */
/* FFT cross-correlation                                               */
/* ------------------------------------------------------------------ */

function fftInPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / size;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    const half = size >> 1;
    for (let start = 0; start < n; start += size) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! / n;
      im[i] = im[i]! / n;
    }
  }
}

/** c[k] = Σ_t a[t]·b[t+k] for every k in [-(a.length-1), b.length-1]; returned with index k + a.length - 1. */
export function crossCorrelate(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const na = a.length;
  const nb = b.length;
  let size = 1;
  while (size < na + nb) size <<= 1;
  const ar = new Float64Array(size);
  const ai = new Float64Array(size);
  const br = new Float64Array(size);
  const bi = new Float64Array(size);
  for (let i = 0; i < na; i++) ar[i] = a[i]!;
  for (let i = 0; i < nb; i++) br[i] = b[i]!;
  fftInPlace(ar, ai, false);
  fftInPlace(br, bi, false);
  // conj(A)·B
  for (let i = 0; i < size; i++) {
    const r = ar[i]! * br[i]! + ai[i]! * bi[i]!;
    const im = ar[i]! * bi[i]! - ai[i]! * br[i]!;
    ar[i] = r;
    ai[i] = im;
  }
  fftInPlace(ar, ai, true);
  const out = new Float64Array(na + nb - 1);
  for (let k = -(na - 1); k <= nb - 1; k++) out[k + na - 1] = ar[k >= 0 ? k : size + k]!;
  return out;
}

function prefixSums(values: Float32Array): { sum: Float64Array; sq: Float64Array } {
  const sum = new Float64Array(values.length + 1);
  const sq = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    sum[i + 1] = sum[i]! + v;
    sq[i + 1] = sq[i]! + v * v;
  }
  return { sum, sq };
}

/* ------------------------------------------------------------------ */
/* Estimation                                                          */
/* ------------------------------------------------------------------ */

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function estimateAudioOffset(
  refMono: Float32Array,
  refRate: number,
  recMono: Float32Array,
  recRate: number,
  options: AudioOffsetOptions = {},
): AudioOffsetResult {
  const envRate = options.envelopeRate ?? ENVELOPE_RATE;
  const maxOffsetSec = Math.max(0, options.maxOffsetSec ?? 2);
  const refStart = options.refStartSec ?? 0;
  const recStart = options.recStartSec ?? 0;
  // Offset between the arrays: array-local rec time = array-local ref time + arrayOffset.
  const expectedArrayOffset = (options.expectedOffsetSec ?? 0) - (recStart - refStart);
  const none: AudioOffsetResult = { offsetSec: null, confidence: 0, correlation: 0, runnerUp: 0 };

  const a = onsetEnvelope(refMono, refRate, envRate);
  const b = onsetEnvelope(recMono, recRate, envRate);
  const na = a.length;
  const nb = b.length;
  if (na < 2 || nb < 2) return none;

  const minOverlap = Math.max(2, Math.floor(Math.min(na, nb) * (options.minOverlapRatio ?? 0.5)));
  const kMin = Math.max(-(na - 1), Math.floor((expectedArrayOffset - maxOffsetSec) * envRate));
  const kMax = Math.min(nb - 1, Math.ceil((expectedArrayOffset + maxOffsetSec) * envRate));
  if (kMin > kMax) return none;

  const xc = crossCorrelate(a, b);
  const pa = prefixSums(a);
  const pb = prefixSums(b);
  const count = kMax - kMin + 1;
  const scores = new Float64Array(count).fill(Number.NaN);
  for (let k = kMin; k <= kMax; k++) {
    const t0 = Math.max(0, -k);
    const t1 = Math.min(na, nb - k);
    const n = t1 - t0;
    if (n < minOverlap) continue;
    const sa = pa.sum[t1]! - pa.sum[t0]!;
    const saa = pa.sq[t1]! - pa.sq[t0]!;
    const sb = pb.sum[t1 + k]! - pb.sum[t0 + k]!;
    const sbb = pb.sq[t1 + k]! - pb.sq[t0 + k]!;
    const sab = xc[k + na - 1]!;
    const va = n * saa - sa * sa;
    const vb = n * sbb - sb * sb;
    if (!(va > 1e-12) || !(vb > 1e-12)) continue;
    scores[k - kMin] = (n * sab - sa * sb) / Math.sqrt(va * vb);
  }

  let best = -1;
  for (let i = 0; i < count; i++) {
    const s = scores[i]!;
    if (Number.isNaN(s)) continue;
    if (best < 0 || s > scores[best]!) best = i;
  }
  if (best < 0) return none;
  const peak = scores[best]!;

  // Sub-frame peak position (parabola through the neighbours).
  let fraction = 0;
  const left = scores[best - 1];
  const right = scores[best + 1];
  if (left !== undefined && right !== undefined && !Number.isNaN(left) && !Number.isNaN(right)) {
    const denominator = left - 2 * peak + right;
    if (denominator < 0) fraction = Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denominator));
  }

  // Runner-up: the best local maximum at least 50 ms away from the winner.
  const exclusion = Math.max(2, Math.round(0.05 * envRate));
  let runnerUp = 0;
  for (let i = 0; i < count; i++) {
    if (Math.abs(i - best) <= exclusion) continue;
    const s = scores[i]!;
    if (Number.isNaN(s)) continue;
    const l = scores[i - 1];
    const r = scores[i + 1];
    const isLocalMax = (l === undefined || Number.isNaN(l) || s >= l) && (r === undefined || Number.isNaN(r) || s >= r);
    if (isLocalMax && s > runnerUp) runnerUp = s;
  }

  const strength = clamp01((peak - 0.05) / 0.35);
  const distinctness = peak > 0 ? clamp01((peak - runnerUp) / (0.5 * peak)) : 0;
  const arrayOffsetSec = (kMin + best + fraction) / envRate;
  return {
    offsetSec: arrayOffsetSec + (recStart - refStart),
    confidence: strength * distinctness,
    correlation: peak,
    runnerUp,
  };
}
