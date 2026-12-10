/** Small numeric helpers shared by the comparison and motion engines. Pure, allocation-light. */

export const RAD_TO_DEG = 180 / Math.PI;

export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Clamps to 0..1; non-finite input becomes 0 so a broken measurement can never look confident. */
export function clamp01(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

/** Wraps an angle in radians to (−π, π]. */
export function wrapPi(angle: number): number {
  const twoPi = 2 * Math.PI;
  let r = angle % twoPi;
  if (r > Math.PI) r -= twoPi;
  else if (r <= -Math.PI) r += twoPi;
  return r;
}

/** 0 below `lo`, 1 above `hi`, smooth in between. */
export function smoothstep(value: number, lo: number, hi: number): number {
  if (value <= lo) return 0;
  if (value >= hi) return 1;
  const t = (value - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

/** Quantile (0..1) of an ascending array with linear interpolation. NaN for an empty array. */
export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const pos = clamp(q, 0, 1) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const a = sorted[lo]!;
  const b = sorted[hi]!;
  return a + (b - a) * (pos - lo);
}

/** Median of the finite values. NaN when there are none. Does not modify the input. */
export function median(values: ArrayLike<number>): number {
  const finite: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]!;
    if (Number.isFinite(v)) finite.push(v);
  }
  finite.sort((x, y) => x - y);
  return quantileSorted(finite, 0.5);
}
