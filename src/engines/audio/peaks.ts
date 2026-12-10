import type { Task } from './task';
import { runTask } from './task';
import type { WaveformPeaks } from './types';

/** Default waveform resolution: 100 buckets per second (10 ms each). */
export const DEFAULT_PEAKS_PER_SECOND = 100;
/** Samples processed between two yields of the chunked variants (~1–3 ms of work). */
const BLOCK = 1 << 18;

function validateRate(name: string, value: number): void {
  if (!(value > 0) || !Number.isFinite(value)) throw new RangeError(`${name}: invalid value ${value}`);
}

/** Task form of `mixToMono` (yields between blocks). */
export function* mixToMonoTask(channels: readonly Float32Array[]): Task<Float32Array> {
  const first = channels[0];
  if (first === undefined) return new Float32Array(0);
  if (channels.length === 1) return first;

  let length = 0;
  for (const channel of channels) length = Math.max(length, channel.length);
  const mono = new Float32Array(length);
  for (let from = 0; from < length; from += BLOCK) {
    const to = Math.min(length, from + BLOCK);
    mixBlock(channels, mono, from, to);
    yield to / length;
  }
  return mono;
}

/** Hot loop kept out of the generator body so engines optimise it as a plain function. */
function mixBlock(channels: readonly Float32Array[], mono: Float32Array, from: number, to: number): void {
  const gain = 1 / channels.length;
  for (let c = 0; c < channels.length; c++) {
    const channel = channels[c]!;
    const end = Math.min(to, channel.length);
    for (let i = from; i < end; i++) mono[i] = mono[i]! + channel[i]!;
  }
  for (let i = from; i < to; i++) mono[i] = mono[i]! * gain;
}

/**
 * Averages all channels into one.
 *
 * - No channels → empty array.
 * - One channel → that same array is returned (no copy; decoded tracks are tens of MB).
 * - Channels of unequal length are treated as zero-padded to the longest one.
 */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  return runTask(mixToMonoTask(channels));
}

/** Task form of `computePeaks` (yields between blocks). */
export function* computePeaksTask(
  mono: Float32Array,
  sampleRate: number,
  peaksPerSecond = DEFAULT_PEAKS_PER_SECOND,
): Task<WaveformPeaks> {
  validateRate('computePeaks sampleRate', sampleRate);
  validateRate('computePeaks peaksPerSecond', peaksPerSecond);

  const length = mono.length;
  const durationSec = length / sampleRate;
  const bucketCount = length === 0 ? 0 : Math.ceil((length * peaksPerSecond) / sampleRate - 1e-9);
  const min = new Float32Array(bucketCount);
  const max = new Float32Array(bucketCount);
  const bucketsPerBlock = Math.max(1, Math.floor(BLOCK / Math.max(1, sampleRate / peaksPerSecond)));

  for (let from = 0; from < bucketCount; from += bucketsPerBlock) {
    const to = Math.min(bucketCount, from + bucketsPerBlock);
    peaksBlock(mono, sampleRate, peaksPerSecond, min, max, from, to);
    yield to / bucketCount;
  }
  return { peaksPerSecond, durationSec, min, max };
}

function peaksBlock(
  mono: Float32Array,
  sampleRate: number,
  peaksPerSecond: number,
  min: Float32Array,
  max: Float32Array,
  fromBucket: number,
  toBucket: number,
): void {
  const length = mono.length;
  for (let bucket = fromBucket; bucket < toBucket; bucket++) {
    // Multiply before dividing: exact bucket edges for integer rates.
    let start = Math.floor((bucket * sampleRate) / peaksPerSecond);
    let end = Math.min(length, Math.floor(((bucket + 1) * sampleRate) / peaksPerSecond));
    if (start >= length) start = length - 1;
    // Fewer than one sample per bucket (sampleRate < peaksPerSecond): reuse the nearest sample.
    if (end <= start) end = start + 1;

    let lo = Infinity;
    let hi = -Infinity;
    for (let i = start; i < end; i++) {
      const v = mono[i]!;
      // NaN fails both comparisons and is skipped.
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    // A bucket made only of NaN draws as silence.
    min[bucket] = lo === Infinity ? 0 : lo;
    max[bucket] = hi === -Infinity ? 0 : hi;
  }
}

/**
 * Min/max envelope for drawing a waveform: one (min, max) pair per bucket of
 * `sampleRate / peaksPerSecond` samples, `ceil(duration * peaksPerSecond)` buckets (the last
 * one may be partial). Values are raw sample values (normally -1..1; not clipped).
 * Use `peaksForColumns` to draw it at any zoom.
 */
export function computePeaks(
  mono: Float32Array,
  sampleRate: number,
  peaksPerSecond = DEFAULT_PEAKS_PER_SECOND,
): WaveformPeaks {
  return runTask(computePeaksTask(mono, sampleRate, peaksPerSecond));
}

/**
 * Resamples peaks for drawing `columns` pixel columns covering [startSec, endSec).
 *
 * Zoomed out (several buckets per column) each column gets the min of the mins and the max of
 * the maxes, so no transient disappears. Zoomed in (less than a bucket per column) each column
 * shows the bucket under it — the waveform gets blocky rather than invented detail.
 * Columns outside the audio are 0.
 */
export function peaksForColumns(
  peaks: WaveformPeaks,
  startSec: number,
  endSec: number,
  columns: number,
): { min: Float32Array; max: Float32Array } {
  const count = Math.max(0, Math.floor(columns));
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  const buckets = peaks.min.length;
  if (count === 0 || buckets === 0 || !(endSec > startSec)) return { min, max };

  const bucketsPerSecond = peaks.peaksPerSecond;
  const columnSec = (endSec - startSec) / count;
  for (let column = 0; column < count; column++) {
    const from = (startSec + column * columnSec) * bucketsPerSecond;
    const to = (startSec + (column + 1) * columnSec) * bucketsPerSecond;
    // The epsilon keeps rounding noise from pulling in a neighbouring bucket.
    let first = Math.floor(from + 1e-7);
    let last = Math.ceil(to - 1e-7) - 1;
    if (last < first) last = first;
    if (last < 0 || first >= buckets) continue;
    first = Math.max(0, first);
    last = Math.min(buckets - 1, last);
    let lo = Infinity;
    let hi = -Infinity;
    for (let b = first; b <= last; b++) {
      if (peaks.min[b]! < lo) lo = peaks.min[b]!;
      if (peaks.max[b]! > hi) hi = peaks.max[b]!;
    }
    min[column] = lo;
    max[column] = hi;
  }
  return { min, max };
}
