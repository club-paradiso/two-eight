/**
 * Coarse structure boundaries ("something changes here": drums enter, chorus starts, music stops).
 *
 * Method (Foote-style novelty): cut the recording into short segments (one per beat when
 * beats are known, else 0.5 s), describe each by its average log band spectrum, and slide a
 * checkerboard kernel along the self-similarity matrix. Where the ~8 s before a point are
 * similar among themselves, the ~8 s after it are similar among themselves, but the two sides
 * differ from each other, novelty is high.
 *
 * Limits: this sees changes in loudness and timbre only. It knows nothing about harmony,
 * melody or lyrics, so a verse → chorus change that keeps the same instrumentation and level
 * is invisible, and a drum fill or a long filter sweep can produce a boundary. Positions are
 * good to about one segment (one beat); treat them as suggestions.
 */
import { clamp01 } from './envelope';
import type { Task } from './task';

/** Band spectrum is averaged down to this many dimensions per segment. */
const FEATURE_DIMS = 20;
/**
 * Distance → similarity scale, in units of ln(amplitude). Two segments whose band levels
 * differ by this much RMS (0.5 ≈ 4.3 dB) have similarity 1/e.
 */
const SIMILARITY_SCALE = 0.5;
/** Novelty below this is never reported (homogeneous material sits around 0 ± 0.03). */
const MIN_NOVELTY = 0.06;
/** Novelty that maps to strength 1. Music ↔ silence reaches ~0.6–0.9; an added drum kit ~0.2–0.4. */
const FULL_NOVELTY = 0.5;

export interface StructureBoundary {
  /** The boundary lies at `edges[segmentIndex]`, i.e. between segments segmentIndex-1 and segmentIndex. */
  segmentIndex: number;
  /** 0..1 */
  strength: number;
}

export interface BoundaryOptions {
  /** Kernel half-width in segments (how much context each side gets). */
  kernelHalfWidth: number;
  /** Minimum distance between two reported boundaries, in frames. */
  minSpacingFrames: number;
}

/**
 * @param logBands   Row-major frameCount × bandCount log band amplitudes.
 * @param edges      Ascending frame positions delimiting the segments (length = segments + 1).
 * Yields progress.
 */
export function* boundariesTask(
  logBands: Float32Array,
  bandCount: number,
  frameCount: number,
  edges: ArrayLike<number>,
  options: BoundaryOptions,
): Task<StructureBoundary[]> {
  const segments = edges.length - 1;
  const half = Math.max(2, Math.round(options.kernelHalfWidth));
  // A boundary needs real context on both sides; this also keeps it away from the very ends.
  const minSide = Math.max(6, half >> 1);
  if (segments < 2 * minSide || bandCount === 0) return [];

  // Segment features: mean log spectrum, bands pooled down to FEATURE_DIMS.
  const dims = Math.min(FEATURE_DIMS, bandCount);
  const dimOfBand = new Uint8Array(bandCount);
  const bandsPerDim = new Float64Array(dims);
  for (let band = 0; band < bandCount; band++) {
    const dim = Math.min(dims - 1, Math.floor((band * dims) / bandCount));
    dimOfBand[band] = dim;
    bandsPerDim[dim] = bandsPerDim[dim]! + 1;
  }
  const features = new Float32Array(segments * dims);
  for (let s = 0; s < segments; s++) {
    let from = Math.max(0, Math.min(frameCount - 1, Math.round(edges[s]!)));
    let to = Math.max(0, Math.min(frameCount, Math.round(edges[s + 1]!)));
    if (to <= from) {
      from = Math.min(from, frameCount - 1);
      to = from + 1;
    }
    const row = s * dims;
    for (let frame = from; frame < to; frame++) {
      const base = frame * bandCount;
      for (let band = 0; band < bandCount; band++) {
        const dim = dimOfBand[band]!;
        features[row + dim] = features[row + dim]! + logBands[base + band]!;
      }
    }
    for (let dim = 0; dim < dims; dim++) {
      features[row + dim] = features[row + dim]! / ((to - from) * bandsPerDim[dim]!);
    }
  }

  // Banded similarity matrix: similarity[i * width + (j - i)] for 0 <= j - i < width.
  const width = 2 * half;
  const similarity = new Float32Array(segments * width);
  for (let i = 0; i < segments; i++) {
    if ((i & 127) === 127) yield (0.6 * i) / segments;
    const rowI = i * dims;
    const last = Math.min(segments, i + width);
    for (let j = i; j < last; j++) {
      const rowJ = j * dims;
      let sum = 0;
      for (let dim = 0; dim < dims; dim++) {
        const d = features[rowI + dim]! - features[rowJ + dim]!;
        sum += d * d;
      }
      similarity[i * width + (j - i)] = Math.exp(-Math.sqrt(sum / dims) / SIMILARITY_SCALE);
    }
  }

  // Gaussian taper: segments close to the candidate boundary count most.
  const taper = new Float64Array(half);
  for (let d = 0; d < half; d++) taper[d] = Math.exp(-0.5 * ((d + 0.5) / (0.5 * half)) ** 2);

  const novelty = new Float32Array(segments + 1);
  for (let k = minSide; k <= segments - minSide; k++) {
    if ((k & 127) === 127) yield 0.6 + (0.4 * k) / segments;
    const first = Math.max(0, k - half);
    const last = Math.min(segments, k + half);
    let within = 0;
    let withinWeight = 0;
    let across = 0;
    let acrossWeight = 0;
    for (let i = first; i < last; i++) {
      const sideI = i < k;
      const weightI = taper[sideI ? k - 1 - i : i - k]!;
      // j > i only: the matrix is symmetric and the diagonal (always 1) carries no information.
      for (let j = i + 1; j < last; j++) {
        const weight = weightI * taper[j < k ? k - 1 - j : j - k]!;
        const value = similarity[i * width + (j - i)]!;
        if (sideI === j < k) {
          within += weight * value;
          withinWeight += weight;
        } else {
          across += weight * value;
          acrossWeight += weight;
        }
      }
    }
    if (withinWeight > 0 && acrossWeight > 0) {
      novelty[k] = within / withinWeight - across / acrossWeight;
    }
  }

  // Peak picking with non-maximum suppression over `minSpacingFrames`.
  const peaks: StructureBoundary[] = [];
  for (let k = minSide; k <= segments - minSide; k++) {
    const value = novelty[k]!;
    if (value < MIN_NOVELTY) continue;
    if (value < novelty[k - 1]! || value <= novelty[k + 1]!) continue;
    peaks.push({ segmentIndex: k, strength: clamp01(value / FULL_NOVELTY) });
  }
  peaks.sort((a, b) => b.strength - a.strength);
  const accepted: StructureBoundary[] = [];
  for (const peak of peaks) {
    const position = edges[peak.segmentIndex]!;
    const tooClose = accepted.some(
      (other) => Math.abs(edges[other.segmentIndex]! - position) < options.minSpacingFrames,
    );
    if (!tooClose) accepted.push(peak);
  }
  accepted.sort((a, b) => a.segmentIndex - b.segmentIndex);
  return accepted;
}
