/**
 * Small numeric helpers shared by the tempo, beat and structure stages.
 */

/** Convolves with a normalised Gaussian of standard deviation `sigma` (in samples); edges are renormalised. */
export function gaussianSmooth(input: ArrayLike<number>, sigma: number): Float32Array {
  const n = input.length;
  const output = new Float32Array(n);
  if (!(sigma > 0)) {
    for (let i = 0; i < n; i++) output[i] = input[i]!;
    return output;
  }
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const kernel = new Float64Array(2 * radius + 1);
  for (let k = -radius; k <= radius; k++) kernel[k + radius] = Math.exp(-0.5 * (k / sigma) ** 2);

  for (let i = 0; i < n; i++) {
    const from = i - radius < 0 ? 0 : i - radius;
    const to = i + radius >= n ? n - 1 : i + radius;
    let acc = 0;
    let weight = 0;
    for (let j = from; j <= to; j++) {
      const w = kernel[j - i + radius]!;
      acc += w * input[j]!;
      weight += w;
    }
    output[i] = acc / weight;
  }
  return output;
}

/** Centred moving average over `2 * radius + 1` samples (shorter at the edges). */
export function movingAverage(input: ArrayLike<number>, radius: number): Float32Array {
  const n = input.length;
  const output = new Float32Array(n);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + input[i]!;
  for (let i = 0; i < n; i++) {
    const from = i - radius < 0 ? 0 : i - radius;
    const to = i + radius >= n ? n - 1 : i + radius;
    output[i] = (prefix[to + 1]! - prefix[from]!) / (to - from + 1);
  }
  return output;
}

/**
 * Turns raw spectral flux into the onset envelope used everywhere else:
 * light smoothing → subtract the local mean (±0.5 s) → keep the positive part → unit RMS.
 * Removing the local mean makes the envelope insensitive to slow loudness changes and to the
 * constant flux "floor" of noisy recordings. Returns all zeros when there is nothing left.
 */
export function conditionOnsetEnvelope(flux: ArrayLike<number>, frameRate: number): Float32Array {
  const smoothed = gaussianSmooth(flux, 1);
  const local = movingAverage(smoothed, Math.max(1, Math.round(0.5 * frameRate)));
  const n = smoothed.length;
  const envelope = new Float32Array(n);
  let sumSquares = 0;
  for (let i = 0; i < n; i++) {
    const v = smoothed[i]! - local[i]!;
    if (v > 0) {
      envelope[i] = v;
      sumSquares += v * v;
    }
  }
  const rms = n > 0 ? Math.sqrt(sumSquares / n) : 0;
  if (rms > 1e-12) {
    const scale = 1 / rms;
    for (let i = 0; i < n; i++) envelope[i] = envelope[i]! * scale;
  } else {
    envelope.fill(0);
  }
  return envelope;
}

/** Linear interpolation into `values` at a fractional index; 0 outside the array. */
export function sampleAt(values: ArrayLike<number>, position: number): number {
  if (!(position >= 0)) return 0;
  const index = Math.floor(position);
  if (index >= values.length - 1) return index === values.length - 1 ? values[index]! : 0;
  const fraction = position - index;
  return values[index]! * (1 - fraction) + values[index + 1]! * fraction;
}

/**
 * Sub-sample offset (-0.5..0.5) of the vertex of the parabola through three equally spaced
 * points whose middle one is the largest. 0 when the points do not form a peak.
 */
export function parabolicOffset(left: number, centre: number, right: number): number {
  const denominator = left - 2 * centre + right;
  if (!(denominator < 0)) return 0;
  const offset = (0.5 * (left - right)) / denominator;
  return offset > 0.5 ? 0.5 : offset < -0.5 ? -0.5 : offset;
}

export function clamp01(value: number): number {
  return value > 1 ? 1 : value > 0 ? value : 0;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
