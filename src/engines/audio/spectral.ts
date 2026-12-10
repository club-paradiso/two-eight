/**
 * Spectral front-end: one STFT pass that yields everything the later stages need.
 *
 *   signal → Hann STFT → ~40 mel-spaced band amplitudes → log compression
 *          → positive spectral flux (onset strength), low-band level, activity
 *
 * Frame `i` is CENTRED on sample `i * hop` (the signal is zero-padded at both ends).
 */
import { Fft } from './fft';
import type { Task } from './task';
import { runTask } from './task';

/** Target analysis frame rate (frames per second). 11025 Hz / 64-sample hop. */
export const TARGET_FRAME_RATE = 172.265625;
/** STFT window length in samples (46 ms at 11025 Hz, 43 ms at 12000 Hz). */
export const WINDOW_SIZE = 512;
/** Number of mel-spaced bands (fewer when the spectrum has too few bins to fill them). */
const MAX_BANDS = 40;
/** Everything below this counts as the "low band" (kick drum / bass fundamentals), used for accent evidence. */
export const LOW_BAND_HZ = 150;
/**
 * Log compression strength: band values are ln(1 + GAMMA * amplitude / reference), where the
 * reference is the full-band amplitude of a loud frame of this recording (95th percentile).
 * With 100, components more than ~40 dB below the loud level are effectively linear (ignored),
 * louder ones are compared on a log scale.
 */
const LOG_GAMMA = 100;
/** Spectral flux compares frames this far apart (seconds); ~2 hops. */
const FLUX_LAG_SEC = 0.0116;
/** A frame is "active" (not silence) when it is within this many dB of the loud reference. */
const ACTIVE_FLOOR_DB = -45;

export interface SpectralFeatures {
  /** Frames per second. */
  frameRate: number;
  frameCount: number;
  bandCount: number;
  /** Number of leading bands that lie entirely below LOW_BAND_HZ (>= 1). */
  lowBandCount: number;
  /** Row-major frameCount × bandCount, log-compressed band amplitudes (>= 0). */
  logBands: Float32Array;
  /** Positive spectral flux averaged over all bands — the raw onset strength. */
  flux: Float32Array;
  /** Log-compressed amplitude of the low band. */
  lowLevel: Float32Array;
  /** 1 where the frame is audibly above silence, else 0. */
  active: Uint8Array;
  /** `flux[f]` compares frame f with frame f - fluxLagFrames. */
  fluxLagFrames: number;
  /**
   * Seconds to ADD to `frameIndex / frameRate` to get the time of the sound event behind a
   * flux peak in that frame. Flux peaks lead the event because a centred window "sees" an
   * onset half a window early and the log compression emphasises that first contact; the lag
   * of the flux difference pulls the other way. A single calibrated constant; see
   * ONSET_LATENCY_WINDOW_FRACTION for what was measured and what error remains.
   */
  onsetLatencySec: number;
  /** True when no frame carries any energy. */
  empty: boolean;
}

/**
 * Onset-time calibration as a fraction of the window duration (see `onsetLatencySec`).
 *
 * Measured with this exact front-end (44.1 and 48 kHz input, synthetic sounds), the flux peak
 * comes BEFORE the true attack by:
 *   loud clean click 0.20 windows (9.4 ms at 11.025 kHz) · kick 0.17–0.19 · snare 0.12
 *   · soft-attack tone 0.06 · quiet hi-hat sitting in noise ~0.
 * 0.14 is a compromise weighted towards drums. What remains is a level/timbre dependent bias
 * of roughly -3..+6.5 ms that this module does not correct (it would need a second, finer
 * analysis pass), on top of the ±3 ms quantisation of the hop.
 */
const ONSET_LATENCY_WINDOW_FRACTION = 0.14;

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (10 ** (mel / 2595) - 1);
}

/**
 * Maps FFT bins 1..size/2 to contiguous mel-spaced bands (bin 0 / DC is dropped).
 * Returns `bandOfBin` (length size/2 + 1, bin 0 unused) and the band count. Bands are at
 * least one bin wide, so at low frequencies they are as narrow as the FFT allows.
 */
function buildBandMap(size: number, sampleRate: number): { bandOfBin: Uint16Array; bandCount: number; lowBandCount: number } {
  const bins = size >> 1;
  const binHz = sampleRate / size;
  const melMax = hzToMel(sampleRate / 2);
  const bandOfBin = new Uint16Array(bins + 1);

  // Upper edge (exclusive bin index) of every band.
  const upperEdges: number[] = [];
  let previous = 1;
  for (let b = 1; b <= MAX_BANDS; b++) {
    const edgeHz = melToHz((melMax * b) / MAX_BANDS);
    let edge = Math.round(edgeHz / binHz) + 1;
    if (b === MAX_BANDS) edge = bins + 1;
    if (edge <= previous) edge = previous + 1;
    if (edge > bins + 1) break;
    upperEdges.push(edge);
    previous = edge;
  }
  // Whatever is left above the last complete band joins it.
  if (upperEdges.length === 0) upperEdges.push(bins + 1);
  upperEdges[upperEdges.length - 1] = bins + 1;

  let lowBandCount = 0;
  let lower = 1;
  upperEdges.forEach((upper, band) => {
    for (let k = lower; k < upper; k++) bandOfBin[k] = band;
    // The band is "low" when its top bin centre is below the low-band limit.
    if ((upper - 1) * binHz < LOW_BAND_HZ) lowBandCount = band + 1;
    lower = upper;
  });

  return { bandOfBin, bandCount: upperEdges.length, lowBandCount: Math.max(1, lowBandCount) };
}

/** `fraction` quantile (0..1) of the positive values in `values`; 0 when there are none. */
function positiveQuantile(values: Float32Array, fraction: number): number {
  const positive: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v > 0) positive.push(v);
  }
  if (positive.length === 0) return 0;
  const sorted = Float32Array.from(positive).sort();
  const index = Math.min(sorted.length - 1, Math.floor(fraction * sorted.length));
  return sorted[index]!;
}

export function hopSizeFor(sampleRate: number): number {
  return Math.max(1, Math.round(sampleRate / TARGET_FRAME_RATE));
}

/** STFT frames computed between two yields (~5 ms of work). */
const FRAMES_PER_BLOCK = 512;

/**
 * Band powers of two real frames with ONE complex FFT: frame A goes into the real part, frame B
 * into the imaginary part, and the two spectra are separated with the conjugate symmetry of
 * real signals: A[k] = (Z[k] + conj Z[N-k]) / 2, B[k] = (Z[k] - conj Z[N-k]) / 2i.
 * Adds |A[k]|^2 into `powerA[band]` and |B[k]|^2 into `powerB[band]` for bins 1..N/2.
 */
export function accumulateBandPowers(
  re: Float64Array,
  im: Float64Array,
  bandOfBin: Uint16Array,
  powerA: Float64Array,
  powerB: Float64Array,
): void {
  const size = re.length;
  const half = size >> 1;
  for (let k = 1; k <= half; k++) {
    const mirror = (size - k) & (size - 1);
    const zr = re[k]!;
    const zi = im[k]!;
    const wr = re[mirror]!;
    const wi = im[mirror]!;
    const ar = zr + wr;
    const ai = zi - wi;
    const br = zi + wi;
    const bi = wr - zr;
    const band = bandOfBin[k]!;
    powerA[band] = powerA[band]! + 0.25 * (ar * ar + ai * ai);
    powerB[band] = powerB[band]! + 0.25 * (br * br + bi * bi);
  }
}

/** Copies the windowed frame centred on `centre` into `target` (zero outside the signal). */
function loadFrame(signal: Float32Array, centre: number, window: Float64Array, target: Float64Array): void {
  const size = window.length;
  const n = signal.length;
  const start = centre - (size >> 1);
  const kStart = start < 0 ? Math.min(size, -start) : 0;
  const kEnd = start + size > n ? Math.max(kStart, n - start) : size;
  for (let k = 0; k < kStart; k++) target[k] = 0;
  for (let k = kStart; k < kEnd; k++) target[k] = signal[start + k]! * window[k]!;
  for (let k = kEnd; k < size; k++) target[k] = 0;
}

/**
 * Runs the STFT and derives all per-frame features. Yields progress between blocks of frames.
 */
export function* spectralFeaturesTask(signal: Float32Array, sampleRate: number): Task<SpectralFeatures> {
  const size = WINDOW_SIZE;
  const hop = hopSizeFor(sampleRate);
  const frameRate = sampleRate / hop;
  const n = signal.length;
  const frameCount = n === 0 ? 0 : Math.floor(n / hop) + 1;
  const { bandOfBin, bandCount, lowBandCount } = buildBandMap(size, sampleRate);

  const window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);

  const fft = new Fft(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const powerA = new Float64Array(bandCount);
  const powerB = new Float64Array(bandCount);

  // Pass 1: linear band amplitudes.
  const bands = new Float32Array(frameCount * bandCount);
  const totalAmp = new Float32Array(frameCount);
  const lowAmp = new Float32Array(frameCount);

  const storeFrame = (frame: number, power: Float64Array): void => {
    let total = 0;
    let low = 0;
    const row = frame * bandCount;
    for (let band = 0; band < bandCount; band++) {
      const p = power[band]!;
      total += p;
      if (band < lowBandCount) low += p;
      bands[row + band] = Math.sqrt(p);
    }
    totalAmp[frame] = Math.sqrt(total);
    lowAmp[frame] = Math.sqrt(low);
  };

  for (let blockStart = 0; blockStart < frameCount; blockStart += FRAMES_PER_BLOCK) {
    const blockEnd = Math.min(frameCount, blockStart + FRAMES_PER_BLOCK);
    for (let frame = blockStart; frame < blockEnd; frame += 2) {
      const paired = frame + 1 < blockEnd;
      loadFrame(signal, frame * hop, window, re);
      if (paired) loadFrame(signal, (frame + 1) * hop, window, im);
      else im.fill(0);
      fft.forward(re, im);
      powerA.fill(0);
      powerB.fill(0);
      accumulateBandPowers(re, im, bandOfBin, powerA, powerB);
      storeFrame(frame, powerA);
      if (paired) storeFrame(frame + 1, powerB);
    }
    yield (0.9 * blockEnd) / frameCount;
  }

  // Pass 2: log compression against a loud-frame reference, then flux.
  const reference = positiveQuantile(totalAmp, 0.95);
  const empty = !(reference > 0);
  const scale = empty ? 0 : LOG_GAMMA / reference;
  const activeFloor = reference * 10 ** (ACTIVE_FLOOR_DB / 20);

  const lowLevel = new Float32Array(frameCount);
  const active = new Uint8Array(frameCount);
  for (let i = 0; i < bands.length; i++) bands[i] = Math.log1p(bands[i]! * scale);
  for (let frame = 0; frame < frameCount; frame++) {
    lowLevel[frame] = Math.log1p(lowAmp[frame]! * scale);
    active[frame] = !empty && totalAmp[frame]! > activeFloor ? 1 : 0;
  }
  yield 0.95;

  // Positive spectral flux. The first `lag` frames have none: comparing them with the silence
  // before the signal would turn the start of ANY recording into an onset, and recordings that
  // start mid-sound (trimmed clips) are common. A beat right at t = 0 is still placed by
  // extrapolation from the following beats.
  const lag = Math.max(1, Math.round(FLUX_LAG_SEC * frameRate));
  const flux = new Float32Array(frameCount);
  for (let frame = lag; frame < frameCount; frame++) {
    const row = frame * bandCount;
    const prev = (frame - lag) * bandCount;
    let sum = 0;
    for (let band = 0; band < bandCount; band++) {
      const d = bands[row + band]! - bands[prev + band]!;
      if (d > 0) sum += d;
    }
    flux[frame] = sum / bandCount;
  }

  return {
    frameRate,
    frameCount,
    bandCount,
    lowBandCount,
    logBands: bands,
    flux,
    lowLevel,
    active,
    fluxLagFrames: lag,
    onsetLatencySec: (ONSET_LATENCY_WINDOW_FRACTION * size) / sampleRate,
    empty,
  };
}

/** Synchronous form of `spectralFeaturesTask`. */
export function computeSpectralFeatures(signal: Float32Array, sampleRate: number): SpectralFeatures {
  return runTask(spectralFeaturesTask(signal, sampleRate));
}
