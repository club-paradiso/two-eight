import type { BeatGrid, TempoSegment } from '@/lib/types';

/**
 * Eight-count grid math.
 *
 * A grid is a piecewise-constant tempo map on one source's media time axis.
 * Beat position 0 is the anchor — the first "1" the user (or the analyser) chose.
 * Positions before the anchor are negative, which is all a pick-up is.
 *
 * Everything here is pure and works in media time. Playback rate never enters:
 * at 0.5× the same beat still sits at the same media time, it just arrives later.
 */

export type GridLike = Pick<BeatGrid, 'segments' | 'countsPerPhrase' | 'countOffset' | 'pickupCounts'>;

export const MIN_BPM = 20;
export const MAX_BPM = 400;

export function isValidGrid(grid: GridLike | null | undefined): grid is GridLike {
  if (!grid || grid.segments.length === 0) return false;
  let previous = -Infinity;
  for (const segment of grid.segments) {
    if (!Number.isFinite(segment.startSec) || !Number.isFinite(segment.bpm)) return false;
    if (segment.bpm < MIN_BPM || segment.bpm > MAX_BPM) return false;
    if (segment.startSec <= previous) return false;
    previous = segment.startSec;
  }
  return grid.countsPerPhrase >= 1;
}

export function createGrid(bpm: number, anchorSec: number, countsPerPhrase = 8): GridLike {
  return { segments: [{ startSec: anchorSec, bpm }], countsPerPhrase, countOffset: 0, pickupCounts: 0 };
}

/** Beat positions at which each segment starts. Index-aligned with `grid.segments`. */
function segmentStartBeats(segments: readonly TempoSegment[]): number[] {
  const out: number[] = [0];
  for (let i = 1; i < segments.length; i += 1) {
    const prev = segments[i - 1]!;
    const cur = segments[i]!;
    out.push(out[i - 1]! + ((cur.startSec - prev.startSec) * prev.bpm) / 60);
  }
  return out;
}

function segmentIndexAtTime(segments: readonly TempoSegment[], timeSec: number): number {
  let index = 0;
  for (let i = 1; i < segments.length; i += 1) {
    if (timeSec >= segments[i]!.startSec) index = i;
    else break;
  }
  return index;
}

/** Fractional beat position at a media time. */
export function beatAtTime(grid: GridLike, timeSec: number): number {
  const { segments } = grid;
  const starts = segmentStartBeats(segments);
  const i = segmentIndexAtTime(segments, timeSec);
  const segment = segments[i]!;
  return starts[i]! + ((timeSec - segment.startSec) * segment.bpm) / 60;
}

/** Media time of a (fractional) beat position. */
export function timeAtBeat(grid: GridLike, beat: number): number {
  const { segments } = grid;
  const starts = segmentStartBeats(segments);
  let i = 0;
  for (let k = 1; k < segments.length; k += 1) {
    if (beat >= starts[k]!) i = k;
    else break;
  }
  const segment = segments[i]!;
  return segment.startSec + ((beat - starts[i]!) * 60) / segment.bpm;
}

export function bpmAtTime(grid: GridLike, timeSec: number): number {
  return grid.segments[segmentIndexAtTime(grid.segments, timeSec)]!.bpm;
}

/** Seconds per beat (media time) at a media time. */
export function beatDurationAt(grid: GridLike, timeSec: number): number {
  return 60 / bpmAtTime(grid, timeSec);
}

const mod = (n: number, m: number): number => ((n % m) + m) % m;

/** Floating-point guard: a time that is 1 µs short of a beat counts as being on it. */
const BEAT_EPS = 1e-6;

export interface CountPosition {
  /** Integer beat index (floor of the position). */
  beatIndex: number;
  /** 0..1 progress through the current beat. */
  phase: number;
  /** 1..countsPerPhrase. */
  count: number;
  /** Index of the eight-count this beat belongs to (can be negative before the anchor). */
  phraseIndex: number;
  /** 0 = first eight, 1 = second eight of the two-eight pair. */
  pairRow: 0 | 1;
  beatStartSec: number;
  beatEndSec: number;
  bpm: number;
}

export function countAtTime(grid: GridLike, timeSec: number): CountPosition {
  const position = beatAtTime(grid, timeSec);
  const beatIndex = Math.floor(position + BEAT_EPS);
  const shifted = beatIndex + grid.countOffset;
  const phraseIndex = Math.floor(shifted / grid.countsPerPhrase);
  return {
    beatIndex,
    phase: Math.min(1, Math.max(0, position - beatIndex)),
    count: mod(shifted, grid.countsPerPhrase) + 1,
    phraseIndex,
    pairRow: mod(phraseIndex, 2) === 0 ? 0 : 1,
    beatStartSec: timeAtBeat(grid, beatIndex),
    beatEndSec: timeAtBeat(grid, beatIndex + 1),
    bpm: bpmAtTime(grid, timeSec),
  };
}

export function countLabelOfBeat(grid: GridLike, beatIndex: number): number {
  return mod(beatIndex + grid.countOffset, grid.countsPerPhrase) + 1;
}

/**
 * Target time when stepping by whole counts.
 * Forward: the next count boundary(ies). Backward: first press returns to the start of the
 * current count, unless we are already within 15% of it — then it goes one further back.
 */
export function stepByCounts(grid: GridLike, timeSec: number, counts: number): number {
  if (counts === 0) return timeSec;
  const position = beatAtTime(grid, timeSec);
  const base = counts > 0 ? Math.floor(position + BEAT_EPS) : Math.ceil(position - 0.15);
  return timeAtBeat(grid, base + counts);
}

/** Start/end of the block of `counts` counts that contains `timeSec`, aligned to the phrase. */
export function countBlockRange(grid: GridLike, timeSec: number, counts: number): { startSec: number; endSec: number; startBeat: number } {
  const beatIndex = Math.floor(beatAtTime(grid, timeSec) + BEAT_EPS);
  const shifted = beatIndex + grid.countOffset;
  const blockStart = Math.floor(shifted / counts) * counts - grid.countOffset;
  return {
    startBeat: blockStart,
    startSec: timeAtBeat(grid, blockStart),
    endSec: timeAtBeat(grid, blockStart + counts),
  };
}

/** Nearest beat boundary — used for snapping loop points and section edges. */
export function snapToBeat(grid: GridLike, timeSec: number, subdivision = 1): number {
  const position = beatAtTime(grid, timeSec) * subdivision;
  return timeAtBeat(grid, Math.round(position) / subdivision);
}

export interface GridLine {
  timeSec: number;
  beatIndex: number;
  count: number;
  isPhraseStart: boolean;
  /** True for the first count of every second eight (start of a two-eight pair). */
  isPairStart: boolean;
}

/**
 * Beat lines inside [startSec, endSec]. When the range holds more than `maxLines`
 * beats the lines are thinned musically (every 2, 4, 8, 16 … counts) so a zoomed-out
 * timeline shows phrase structure instead of a solid wall.
 */
export function gridLines(grid: GridLike, startSec: number, endSec: number, maxLines = 400): { lines: GridLine[]; every: number } {
  if (endSec <= startSec) return { lines: [], every: 1 };
  const first = Math.ceil(beatAtTime(grid, startSec) - BEAT_EPS);
  const last = Math.floor(beatAtTime(grid, endSec) + BEAT_EPS);
  const total = last - first + 1;
  let every = 1;
  while (total / every > maxLines) every *= 2;
  const cpp = grid.countsPerPhrase;
  const lines: GridLine[] = [];
  for (let beat = first; beat <= last; beat += 1) {
    const shifted = beat + grid.countOffset;
    if (mod(shifted, every) !== 0) continue;
    const count = mod(shifted, cpp) + 1;
    const phrase = Math.floor(shifted / cpp);
    lines.push({
      timeSec: timeAtBeat(grid, beat),
      beatIndex: beat,
      count,
      isPhraseStart: count === 1,
      isPairStart: count === 1 && mod(phrase, 2) === 0,
    });
  }
  return { lines, every };
}

/* ------------------------------------------------------------------ */
/* Corrections                                                         */
/* ------------------------------------------------------------------ */

/** Multiplies every tempo (×2 double-time, ×0.5 half-time). The anchor stays where it is. */
export function scaleTempo<G extends GridLike>(grid: G, factor: number): G {
  return { ...grid, segments: grid.segments.map((s) => ({ ...s, bpm: clampBpm(s.bpm * factor) })) };
}

/** Changes the tempo of the segment under `timeSec` (the first segment by default). */
export function setBpm<G extends GridLike>(grid: G, bpm: number, timeSec?: number): G {
  const index = timeSec === undefined ? 0 : segmentIndexAtTime(grid.segments, timeSec);
  return {
    ...grid,
    segments: grid.segments.map((s, i) => (i === index ? { ...s, bpm: clampBpm(bpm) } : s)),
  };
}

/** Slides the whole grid in time (count offset correction in seconds). */
export function shiftGrid<G extends GridLike>(grid: G, deltaSec: number): G {
  return { ...grid, segments: grid.segments.map((s) => ({ ...s, startSec: s.startSec + deltaSec })) };
}

/**
 * "This moment is count N": slides the grid by less than one phrase so that `timeSec`
 * lands exactly on that count, keeping every tempo.
 */
export function setCountAt<G extends GridLike>(grid: G, timeSec: number, count = 1): G {
  const position = beatAtTime(grid, timeSec);
  const nearestBeat = Math.round(position);
  // First, slide so the moment is exactly on a beat …
  const slid = shiftGrid(grid, timeSec - timeAtBeat(grid, nearestBeat));
  // … then relabel so that beat carries the requested count.
  const current = mod(nearestBeat + slid.countOffset, slid.countsPerPhrase) + 1;
  const offset = mod(slid.countOffset + (count - current), slid.countsPerPhrase);
  return { ...slid, countOffset: offset };
}

/** Relabels counts without moving any beat. */
export function rotateCounts<G extends GridLike>(grid: G, delta: number): G {
  return { ...grid, countOffset: mod(grid.countOffset + delta, grid.countsPerPhrase) };
}

/**
 * Starts a new tempo at (the beat nearest to) `timeSec`. The boundary is snapped to a
 * beat so count labels stay continuous across the change.
 */
export function addTempoChange<G extends GridLike>(grid: G, timeSec: number, bpm: number): G {
  const snapped = snapToBeat(grid, timeSec);
  if (snapped <= grid.segments[0]!.startSec) return setBpm(grid, bpm);
  const kept = grid.segments.filter((s) => Math.abs(s.startSec - snapped) > 1e-4);
  const segments = [...kept, { startSec: snapped, bpm: clampBpm(bpm) }].sort((a, b) => a.startSec - b.startSec);
  return { ...grid, segments };
}

export function removeTempoChange<G extends GridLike>(grid: G, segmentIndex: number): G {
  if (segmentIndex <= 0 || segmentIndex >= grid.segments.length) return grid;
  return { ...grid, segments: grid.segments.filter((_, i) => i !== segmentIndex) };
}

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return 120;
  return Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
}

/* ------------------------------------------------------------------ */
/* Tap tempo                                                           */
/* ------------------------------------------------------------------ */

export interface TapEstimate {
  bpm: number;
  /** Media time of the first tap according to the fitted line (less jittery than the raw tap). */
  anchorSec: number;
  /** RMS deviation of taps from the fitted grid, in beats. Below ~0.08 is a steady hand. */
  jitterBeats: number;
  taps: number;
}

/**
 * Least-squares tempo from tap times (media seconds, ascending). Needs at least 4 taps.
 * A regression over all taps is far steadier than averaging the last few intervals.
 */
export function tempoFromTaps(tapTimesSec: readonly number[]): TapEstimate | null {
  const n = tapTimesSec.length;
  if (n < 4) return null;
  let sumI = 0;
  let sumT = 0;
  let sumII = 0;
  let sumIT = 0;
  for (let i = 0; i < n; i += 1) {
    const t = tapTimesSec[i]!;
    sumI += i;
    sumT += t;
    sumII += i * i;
    sumIT += i * t;
  }
  const denominator = n * sumII - sumI * sumI;
  if (denominator === 0) return null;
  const slope = (n * sumIT - sumI * sumT) / denominator; // seconds per beat
  const intercept = (sumT - slope * sumI) / n;
  if (!(slope > 0)) return null;
  const bpm = 60 / slope;
  if (bpm < MIN_BPM || bpm > MAX_BPM) return null;
  let squared = 0;
  for (let i = 0; i < n; i += 1) {
    const residual = (tapTimesSec[i]! - (intercept + slope * i)) / slope;
    squared += residual * residual;
  }
  return { bpm, anchorSec: intercept, jitterBeats: Math.sqrt(squared / n), taps: n };
}

/* ------------------------------------------------------------------ */
/* From automatic analysis                                             */
/* ------------------------------------------------------------------ */

export interface DetectedTempo {
  beats: ArrayLike<number>;
  tempoSegments: ReadonlyArray<{ startSec: number; bpm: number }>;
  bpm: number | null;
}

/**
 * Builds a grid proposal from tracked beats. `anchorBeatIndex` selects which tracked
 * beat is count 1 (a downbeat candidate). Returns null when there is no usable tempo.
 *
 * With a single stable tempo the BPM is re-fitted against all tracked beats, because a
 * 0.2 BPM error drifts a full count over a four-minute song.
 */
export function gridFromDetection(detected: DetectedTempo, anchorBeatIndex = 0, countsPerPhrase = 8): GridLike | null {
  const n = detected.beats.length;
  if (detected.bpm === null || n < 4) return null;
  const anchorIndex = Math.min(Math.max(0, anchorBeatIndex), n - 1);
  const anchorSec = detected.beats[anchorIndex]!;

  if (detected.tempoSegments.length <= 1) {
    const fit = tempoFromTaps(Array.from({ length: n }, (_, i) => detected.beats[i]!));
    const bpm = fit ? fit.bpm : detected.bpm;
    // Anchor on the fitted line rather than on one noisy beat.
    const fittedAnchor = fit ? fit.anchorSec + (anchorIndex * 60) / fit.bpm : anchorSec;
    return createGrid(clampBpm(bpm), fittedAnchor, countsPerPhrase);
  }

  // Piecewise tempo: keep each detected segment, snapping its start to the nearest tracked beat.
  const beatsArray = Array.from({ length: n }, (_, i) => detected.beats[i]!);
  const nearestBeat = (t: number): number => {
    let best = beatsArray[0]!;
    for (const b of beatsArray) if (Math.abs(b - t) < Math.abs(best - t)) best = b;
    return best;
  };
  const segments: TempoSegment[] = [];
  for (const segment of detected.tempoSegments) {
    const startSec = segments.length === 0 ? anchorSec : nearestBeat(segment.startSec);
    const previous = segments[segments.length - 1];
    if (previous && startSec <= previous.startSec + 1e-3) {
      previous.bpm = clampBpm(segment.bpm);
      continue;
    }
    segments.push({ startSec, bpm: clampBpm(segment.bpm) });
  }
  // The first segment's tempo applies from the anchor even if the anchor is later than its start.
  if (segments.length === 0) return null;
  // Each junction sits on a tracked beat, so a whole number of beats must fit between two
  // segment starts. Otherwise every count after the junction would be shifted by a fraction
  // of a beat. Fit the earlier segment's tempo to that whole number (a tiny change).
  for (let i = 1; i < segments.length; i += 1) {
    const prev = segments[i - 1]!;
    const span = segments[i]!.startSec - prev.startSec;
    const whole = Math.round((span * prev.bpm) / 60);
    if (whole >= 1) prev.bpm = clampBpm((whole * 60) / span);
  }
  return { segments, countsPerPhrase, countOffset: 0, pickupCounts: 0 };
}

/** Even section suggestions: one per `phrases` eight-counts across [fromSec, toSec]. */
export function phraseRanges(grid: GridLike, fromSec: number, toSec: number, phrases = 2): Array<{ startSec: number; endSec: number }> {
  const counts = grid.countsPerPhrase * phrases;
  const out: Array<{ startSec: number; endSec: number }> = [];
  let { startBeat } = countBlockRange(grid, Math.max(fromSec, grid.segments[0]!.startSec), counts);
  for (let guard = 0; guard < 2000; guard += 1) {
    const startSec = timeAtBeat(grid, startBeat);
    const endSec = timeAtBeat(grid, startBeat + counts);
    if (startSec >= toSec) break;
    if (endSec > fromSec) out.push({ startSec: Math.max(0, startSec), endSec: Math.min(toSec, endSec) });
    startBeat += counts;
  }
  return out;
}
