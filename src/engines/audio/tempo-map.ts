/**
 * Tempo over time: finds the stretches of the recording that hold a steady tempo.
 *
 *   1. Tempogram: comb score per tempo for 8 s windows hopped by 1 s.
 *   2. Viterbi path through it — free to drift by 1 % per second, paying a fixed price for
 *      any larger jump, so it only changes tempo when several windows in a row insist.
 *   3. The path is cut wherever it leaves a ±3 % band; each piece is re-estimated on its own
 *      full span (precise tempo + confidence). Pieces that are short or not confidently
 *      periodic are "unstable" and get absorbed by a stable neighbour.
 *   4. Neighbouring stable pieces that agree within 3 % — also at exactly half/double time,
 *      e.g. a half-time bridge — are merged.
 *
 * Limits: a tempo change is located to about ±1 s here (then refined by `refineBoundary`),
 * a stable stretch must last roughly 8 s to be recognised, and a continuous accelerando is
 * reported as "no stable run", not as a ramp.
 */
import { gaussianSmooth, median, sampleAt } from './envelope';
import { autocorrelation } from './fft';
import type { TempoEstimate, TempoRange } from './tempo';
import { combScore, estimateTempo, tempoPrior } from './tempo';
import type { Task } from './task';

const WINDOW_SEC = 8;
const HOP_SEC = 1;
/** Below this length the recording is analysed as one piece. */
const MIN_MAP_SEC = 16;
/** Tempo grid of the tempogram: 1 % steps. */
const GRID_RATIO = 1.01;
/** Price of a tempo jump, in units of a typical window's best comb score. */
const SWITCH_PENALTY = 2;
/** Two tempi within this ratio count as "the same tempo". */
const SAME_TEMPO_RATIO = 1.03;
/** A piece must span at least this many windows (hops) to be considered stable. */
const MIN_RUN_WINDOWS = 4;
/** ...and reach this confidence when estimated on its own. */
export const MIN_RUN_CONFIDENCE = 0.2;

export interface TempoRun {
  /** Frame span [startFrame, endFrame) this tempo governs. Runs are contiguous and cover everything. */
  startFrame: number;
  endFrame: number;
  estimate: TempoEstimate;
}

export interface TempoMap {
  /** Stable runs in time order. Empty when no steady pulse was found anywhere. */
  runs: TempoRun[];
  /** Share (0..1) of the recording that lies in stable runs BEFORE unstable gaps were absorbed. */
  coverage: number;
}

/** log(a / b) folded so that exact half/double time counts as (almost) no difference. */
function foldedLogRatio(a: number, b: number): number {
  const ratio = Math.log2(a / b);
  let best = ratio;
  for (const shift of [-1, 1]) {
    if (Math.abs(ratio + shift) < Math.abs(best)) best = ratio + shift;
  }
  return best;
}

function isSameTempo(a: number, b: number): boolean {
  return Math.abs(foldedLogRatio(a, b)) <= Math.log2(SAME_TEMPO_RATIO);
}

interface Piece {
  firstWindow: number;
  lastWindow: number;
  startFrame: number;
  endFrame: number;
  estimate: TempoEstimate | null;
  stable: boolean;
}

/**
 * Tempo-change position between two runs, refined from "which window" to "which beat":
 * for every frame near the coarse boundary, compare how well the envelope repeats one period
 * of tempo A away versus one period of tempo B away, and put the boundary where the running
 * advantage of A over B peaks.
 */
function refineBoundary(
  envelope: ArrayLike<number>,
  smooth: Float32Array,
  coarse: number,
  lower: number,
  upper: number,
  periodA: number,
  periodB: number,
  frameRate: number,
): number {
  const reach = Math.round(6 * frameRate);
  const from = Math.max(lower, coarse - reach);
  const to = Math.min(upper, coarse + reach);
  if (to - from < 2) return coarse;

  const evidence = (frame: number, period: number): number =>
    envelope[frame]! * (sampleAt(smooth, frame - period) + sampleAt(smooth, frame + period));

  // Advantage of "A up to s, B from s" relative to "B everywhere", as a prefix sum over s.
  let running = 0;
  let best = 0;
  let bestFrame = from;
  for (let frame = from; frame < to; frame++) {
    running += evidence(frame, periodA) - evidence(frame, periodB);
    if (running > best) {
      best = running;
      bestFrame = frame + 1;
    }
  }
  return bestFrame;
}

/** Builds the tempo map of a conditioned onset envelope. Yields progress. */
export function* tempoMapTask(envelope: Float32Array, frameRate: number, range: TempoRange): Task<TempoMap> {
  const n = envelope.length;
  const windowLength = Math.round(WINDOW_SEC * frameRate);
  const hop = Math.max(1, Math.round(HOP_SEC * frameRate));
  if (n < MIN_MAP_SEC * frameRate) {
    const estimate = estimateTempo(envelope, 0, n, frameRate, range);
    if (estimate === null || estimate.confidence < MIN_RUN_CONFIDENCE) return { runs: [], coverage: 0 };
    return { runs: [{ startFrame: 0, endFrame: n, estimate }], coverage: 1 };
  }
  const windowCount = Math.floor((n - windowLength) / hop) + 1;

  // 1. Tempogram.
  const gridSize = Math.floor(Math.log(range.maxBpm / range.minBpm) / Math.log(GRID_RATIO)) + 1;
  const gridBpm = new Float64Array(gridSize);
  for (let g = 0; g < gridSize; g++) gridBpm[g] = range.minBpm * GRID_RATIO ** g;
  const maxLag = windowLength >> 1;
  const emission = new Float32Array(windowCount * gridSize);
  const windowBest: number[] = [];
  for (let w = 0; w < windowCount; w++) {
    if ((w & 7) === 7) yield (0.8 * w) / windowCount;
    const start = w * hop;
    const acf = autocorrelation(envelope, start, start + windowLength, maxLag);
    let best = 0;
    if (acf[0]! > 0) {
      for (let g = 0; g < gridSize; g++) {
        const bpm = gridBpm[g]!;
        const comb = combScore(acf, maxLag, (60 * frameRate) / bpm);
        const value = comb > 0 ? comb * tempoPrior(bpm) : 0;
        emission[w * gridSize + g] = value;
        if (value > best) best = value;
      }
    }
    windowBest.push(best);
  }

  // 2. Viterbi.
  const penalty = SWITCH_PENALTY * median(windowBest);
  const score = new Float64Array(gridSize);
  const next = new Float64Array(gridSize);
  const back = new Int32Array(windowCount * gridSize);
  for (let g = 0; g < gridSize; g++) score[g] = emission[g]!;
  for (let w = 1; w < windowCount; w++) {
    let bestAny = 0;
    for (let g = 1; g < gridSize; g++) if (score[g]! > score[bestAny]!) bestAny = g;
    const jumpScore = score[bestAny]! - penalty;
    for (let g = 0; g < gridSize; g++) {
      let from = g;
      let value = score[g]!;
      if (g > 0 && score[g - 1]! > value) {
        value = score[g - 1]!;
        from = g - 1;
      }
      if (g + 1 < gridSize && score[g + 1]! > value) {
        value = score[g + 1]!;
        from = g + 1;
      }
      if (jumpScore > value) {
        value = jumpScore;
        from = bestAny;
      }
      next[g] = value + emission[w * gridSize + g]!;
      back[w * gridSize + g] = from;
    }
    score.set(next);
  }
  const path = new Int32Array(windowCount);
  let state = 0;
  for (let g = 1; g < gridSize; g++) if (score[g]! > score[state]!) state = g;
  for (let w = windowCount - 1; w >= 0; w--) {
    path[w] = state;
    state = back[w * gridSize + state]!;
  }

  // 3. Cut the path into pieces that stay within ±3 % of where they started.
  const boundaryAfter = (window: number): number =>
    Math.min(n, Math.round((window + 0.5) * hop + windowLength / 2));
  const pieces: Piece[] = [];
  let pieceStart = 0;
  for (let w = 1; w <= windowCount; w++) {
    const anchor = gridBpm[path[pieceStart]!]!;
    if (w < windowCount && isSameTempo(gridBpm[path[w]!]!, anchor)) continue;
    pieces.push({
      firstWindow: pieceStart,
      lastWindow: w - 1,
      startFrame: pieceStart === 0 ? 0 : boundaryAfter(pieceStart - 1),
      endFrame: w === windowCount ? n : boundaryAfter(w - 1),
      estimate: null,
      stable: false,
    });
    pieceStart = w;
  }

  let stableFrames = 0;
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]!;
    yield 0.8 + (0.15 * index) / pieces.length;
    const windows = piece.lastWindow - piece.firstWindow + 1;
    // The only piece of a recording is judged on confidence alone.
    if (windows < MIN_RUN_WINDOWS && pieces.length > 1) continue;
    piece.estimate = estimateTempo(envelope, piece.startFrame, piece.endFrame, frameRate, range);
    piece.stable = piece.estimate !== null && piece.estimate.confidence >= MIN_RUN_CONFIDENCE;
    if (piece.stable) stableFrames += piece.endFrame - piece.startFrame;
  }
  const coverage = n > 0 ? stableFrames / n : 0;

  // 4. Merge stable pieces of the same tempo (absorbing whatever lies between them), then
  //    hand the remaining unstable gaps to the stable piece before them.
  const runs: TempoRun[] = [];
  for (const piece of pieces) {
    if (!piece.stable || piece.estimate === null) continue;
    const previous = runs[runs.length - 1];
    if (previous !== undefined && isSameTempo(previous.estimate.bpm, piece.estimate.bpm)) {
      const merged = estimateTempo(envelope, previous.startFrame, piece.endFrame, frameRate, range);
      if (merged !== null && merged.confidence >= MIN_RUN_CONFIDENCE) {
        previous.endFrame = piece.endFrame;
        previous.estimate = merged;
        continue;
      }
    }
    if (previous !== undefined) previous.endFrame = piece.startFrame;
    runs.push({ startFrame: piece.startFrame, endFrame: piece.endFrame, estimate: piece.estimate });
  }
  const firstRun = runs[0];
  const lastRun = runs[runs.length - 1];
  if (firstRun === undefined || lastRun === undefined) return { runs: [], coverage: 0 };
  firstRun.startFrame = 0;
  lastRun.endFrame = n;

  // 5. Sharpen the boundaries between runs of different tempo.
  if (runs.length > 1) {
    const smooth = gaussianSmooth(envelope, 2);
    const margin = Math.round(2 * frameRate);
    for (let i = 1; i < runs.length; i++) {
      const a = runs[i - 1]!;
      const b = runs[i]!;
      const boundary = refineBoundary(
        envelope,
        smooth,
        b.startFrame,
        a.startFrame + margin,
        b.endFrame - margin,
        a.estimate.periodFrames,
        b.estimate.periodFrames,
        frameRate,
      );
      a.endFrame = boundary;
      b.startFrame = boundary;
    }
  }

  return { runs, coverage };
}
