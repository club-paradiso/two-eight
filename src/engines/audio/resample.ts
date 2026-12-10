/**
 * Integer-factor decimation with a windowed-sinc anti-aliasing low-pass.
 *
 * Beat analysis does not need anything above ~5 kHz, and running the STFT at ~11 kHz instead
 * of 44.1/48 kHz makes it 4x cheaper. The filter is deliberately short, so it is only good
 * enough for onset detection — NOT for playback. Measured response is documented next to the
 * constants below.
 */
import type { Task } from './task';
import { runTask } from './task';

/**
 * Filter half-length in input samples per decimation step (taps = 2 * 5 * factor + 1).
 * Measured with sine tones (resample/dsp tests; factors 2, 4, 9), relative to the OUTPUT
 * Nyquist frequency: within 1.1 dB up to 0.66, -3 dB at 0.76, -4.4 dB at 0.8. Tones above it
 * that alias into the band are down by >= 44 dB from 1.2x the output Nyquist frequency on.
 */
const TAPS_PER_SIDE = 5;
/** -6 dB point as a fraction of the output sample rate (0.5 would be its Nyquist frequency). */
const CUTOFF_OF_OUTPUT_RATE = 0.42;

/** Sample rate the analysis front-end aims for. */
export const ANALYSIS_SAMPLE_RATE = 11025;

/** Integer decimation factor that brings `sampleRate` closest to ANALYSIS_SAMPLE_RATE (>= 1). */
export function chooseDecimationFactor(sampleRate: number, targetRate = ANALYSIS_SAMPLE_RATE): number {
  return Math.max(1, Math.round(sampleRate / targetRate));
}

function designLowPass(factor: number): Float64Array {
  const halfLength = TAPS_PER_SIDE * factor;
  const taps = 2 * halfLength + 1;
  // Cut-off (-6 dB point) as a fraction of the INPUT sample rate.
  const cutoff = CUTOFF_OF_OUTPUT_RATE / factor;
  const kernel = new Float64Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - halfLength;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    // Hann window (non-zero end points).
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (taps + 1));
    const value = sinc * window;
    kernel[i] = value;
    sum += value;
  }
  for (let i = 0; i < taps; i++) kernel[i] = kernel[i]! / sum;
  return kernel;
}

/** Output samples computed between two yields (~1–3 ms of work at factor 4). */
const BLOCK = 1 << 15;

/**
 * Returns `input` low-passed and decimated by `factor`. Output sample `j` is aligned with input
 * sample `j * factor` (zero group delay). `factor === 1` returns the input unchanged (no copy).
 * Yields progress between blocks.
 */
export function* decimateTask(input: Float32Array, factor: number): Task<Float32Array> {
  if (!Number.isInteger(factor) || factor < 1) throw new RangeError(`decimate: invalid factor ${factor}`);
  if (factor === 1) return input;

  const kernel = designLowPass(factor);
  const outLength = Math.ceil(input.length / factor);
  const output = new Float32Array(outLength);
  for (let from = 0; from < outLength; from += BLOCK) {
    const to = Math.min(outLength, from + BLOCK);
    filterBlock(input, factor, kernel, output, from, to);
    yield to / outLength;
  }
  return output;
}

function filterBlock(
  input: Float32Array,
  factor: number,
  kernel: Float64Array,
  output: Float32Array,
  from: number,
  to: number,
): void {
  const taps = kernel.length;
  const halfLength = (taps - 1) >> 1;
  const n = input.length;
  for (let j = from; j < to; j++) {
    const first = j * factor - halfLength;
    let acc = 0;
    if (first >= 0 && first + taps <= n) {
      for (let k = 0; k < taps; k++) acc += kernel[k]! * input[first + k]!;
    } else {
      // Edges: samples outside the signal count as zero.
      const kStart = first < 0 ? -first : 0;
      const kEnd = first + taps > n ? n - first : taps;
      for (let k = kStart; k < kEnd; k++) acc += kernel[k]! * input[first + k]!;
    }
    output[j] = acc;
  }
}

/** Synchronous form of `decimateTask`. */
export function decimate(input: Float32Array, factor: number): Float32Array {
  return runTask(decimateTask(input, factor));
}
