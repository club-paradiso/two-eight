/**
 * Beat tracking by dynamic programming (Ellis, "Beat Tracking by Dynamic Programming", 2007).
 *
 * Every frame gets the best total score of any beat sequence ending there: its own onset
 * strength plus the best predecessor, where a predecessor is penalised by the squared log
 * ratio between its distance and the expected beat period. Following the back-pointers from
 * the best final frame yields the beat sequence. The expected period may change over time
 * (one value per frame), which is how tempo changes are followed.
 *
 * Limits:
 * - The tracker decides the beat PHASE by total onset strength. Music whose off-beats are
 *   louder than its beats (reggae skank, some funk) can be tracked half a beat off.
 * - Frames are ~5.8 ms apart, so raw beat positions are quantised to that; the caller refines
 *   them (parabolic interpolation, interpolation across unsupported stretches).
 */
import type { Task } from './task';

/**
 * Weight of the tempo penalty. Onset scores are in units of the envelope's RMS (a clear onset
 * is ~3–6). With 300, being 5 % off the expected period costs 0.7 and 10 % costs 2.7, so the
 * tracker follows expressive timing but will not hop to a neighbouring sixteenth (25 %, 15).
 */
const TIGHTNESS = 300;

interface PenaltyTable {
  period: number;
  /** Smallest / largest predecessor distance considered. */
  minStep: number;
  maxStep: number;
  /** penalty[step - minStep] = -TIGHTNESS * ln(step / period)^2 */
  penalty: Float64Array;
}

function buildPenaltyTable(period: number): PenaltyTable {
  const minStep = Math.max(1, Math.round(period / 2));
  const maxStep = Math.max(minStep, Math.round(period * 2));
  const penalty = new Float64Array(maxStep - minStep + 1);
  for (let step = minStep; step <= maxStep; step++) {
    const d = Math.log(step / period);
    penalty[step - minStep] = -TIGHTNESS * d * d;
  }
  return { period, minStep, maxStep, penalty };
}

/** Frames processed between two yields (~1 ms of work). */
const FRAMES_PER_BLOCK = 4096;

/**
 * @param score    Onset strength per frame (>= 0, roughly unit RMS).
 * @param periods  Expected beat period in frames for every frame (same length as `score`).
 * @returns Beat positions as ascending integer frame indices. Yields progress.
 */
export function* trackBeatsTask(score: Float32Array, periods: Float32Array): Task<number[]> {
  const n = score.length;
  if (n === 0) return [];

  const cumulative = new Float64Array(n);
  const backlink = new Int32Array(n).fill(-1);
  const state = { table: buildPenaltyTable(periods[0]!) };
  for (let from = 0; from < n; from += FRAMES_PER_BLOCK) {
    const to = Math.min(n, from + FRAMES_PER_BLOCK);
    forwardPass(score, periods, cumulative, backlink, state, from, to);
    yield to / n;
  }

  // The last beat is the best-scoring frame within the final beat period.
  const finalPeriod = Math.max(1, Math.round(periods[n - 1]!));
  let tail = n - 1;
  for (let t = Math.max(0, n - finalPeriod); t < n; t++) {
    if (cumulative[t]! > cumulative[tail]!) tail = t;
  }

  const beats: number[] = [];
  for (let t = tail; t >= 0; t = backlink[t]!) beats.push(t);
  beats.reverse();
  return beats;
}

/** Dynamic-programming recursion for frames [from, to). */
function forwardPass(
  score: Float32Array,
  periods: Float32Array,
  cumulative: Float64Array,
  backlink: Int32Array,
  state: { table: PenaltyTable },
  from: number,
  to: number,
): void {
  let table = state.table;
  for (let t = from; t < to; t++) {
    const period = periods[t]!;
    if (period !== table.period) table = buildPenaltyTable(period);

    const { minStep, maxStep, penalty } = table;
    let best = -Infinity;
    let bestFrame = -1;
    const lastStep = maxStep < t ? maxStep : t;
    for (let step = minStep; step <= lastStep; step++) {
      const value = cumulative[t - step]! + penalty[step - minStep]!;
      if (value > best) {
        best = value;
        bestFrame = t - step;
      }
    }
    if (bestFrame >= 0) {
      cumulative[t] = score[t]! + best;
      backlink[t] = bestFrame;
    } else {
      cumulative[t] = score[t]!;
    }
  }
  state.table = table;
}
