/** Stand-in for a NaN / infinite cell cost. */
const NON_FINITE_COST = 1e12;

/**
 * Dynamic time warping with a Sakoe–Chiba band.
 *
 * Aligns index sequences 0..n−1 and 0..m−1 so that the summed `cost(i, j)` along a monotone
 * path from (0, 0) to (n−1, m−1) is minimal. Steps: (i−1, j−1), (i−1, j), (i, j−1); every cell on
 * the path counts once. Only cells with |i − j| ≤ band are visited; the band is widened to
 * |n − m| when the lengths differ, otherwise no path would exist.
 *
 * `stepPenalty` (default 0) is added for every non-diagonal step, so the path only leaves the
 * diagonal when that lowers the cost by more than the penalty (it keeps the warp from "explaining
 * away" a real difference by pairing with a slightly different moment).
 *
 * `cost` is called exactly once per visited cell; a non-finite cost counts as 1e12. Ties prefer
 * the diagonal, then (i−1, j), so the result is deterministic. `meanCost` is the summed cell cost
 * along the path (penalties excluded) divided by the path length; it is NaN when either sequence
 * is empty (there is nothing to average).
 */
export function dtw(
  n: number,
  m: number,
  cost: (i: number, j: number) => number,
  band: number,
  opts?: { stepPenalty?: number },
): { path: Array<[number, number]>; meanCost: number } {
  if (!Number.isInteger(n) || !Number.isInteger(m) || n <= 0 || m <= 0) {
    return { path: [], meanCost: Number.NaN };
  }
  const requested = Number.isFinite(band) ? Math.max(0, Math.floor(band)) : Math.max(n, m);
  const w = Math.min(Math.max(requested, Math.abs(n - m)), Math.max(n, m));
  const width = 2 * w + 1;
  const penalty = opts?.stepPenalty !== undefined && opts.stepPenalty > 0 ? opts.stepPenalty : 0;
  const cellCost = new Float64Array(n * width);

  // Row i stores columns i−w … i+w; column j lives at offset j − i + w.
  const acc = new Float64Array(n * width).fill(Number.POSITIVE_INFINITY);
  // 0 = start, 1 = diagonal, 2 = from (i−1, j), 3 = from (i, j−1)
  const step = new Uint8Array(n * width);

  for (let i = 0; i < n; i += 1) {
    const jFrom = Math.max(0, i - w);
    const jTo = Math.min(m - 1, i + w);
    for (let j = jFrom; j <= jTo; j += 1) {
      const k = j - i + w;
      const raw = cost(i, j);
      // A broken cost must not break the path: treat it as prohibitively expensive.
      const c = Number.isFinite(raw) ? raw : NON_FINITE_COST;
      cellCost[i * width + k] = c;
      if (i === 0 && j === 0) {
        acc[k] = c;
        continue;
      }
      let best = Number.POSITIVE_INFINITY;
      let from = 0;
      if (i > 0 && j > 0) {
        // (i−1, j−1) sits at the same offset k in the previous row.
        const v = acc[(i - 1) * width + k]!;
        if (v < best) {
          best = v;
          from = 1;
        }
      }
      if (i > 0 && k + 1 < width) {
        const v = acc[(i - 1) * width + k + 1]! + penalty;
        if (v < best) {
          best = v;
          from = 2;
        }
      }
      if (j > 0 && k - 1 >= 0) {
        const v = acc[i * width + k - 1]! + penalty;
        if (v < best) {
          best = v;
          from = 3;
        }
      }
      acc[i * width + k] = best + c;
      step[i * width + k] = from;
    }
  }

  const path: Array<[number, number]> = [];
  let total = 0;
  let i = n - 1;
  let j = m - 1;
  for (;;) {
    path.push([i, j]);
    total += cellCost[i * width + (j - i + w)]!;
    const from = step[i * width + (j - i + w)]!;
    if (from === 1) {
      i -= 1;
      j -= 1;
    } else if (from === 2) {
      i -= 1;
    } else if (from === 3) {
      j -= 1;
    } else {
      break;
    }
  }
  path.reverse();
  return { path, meanCost: total / path.length };
}
