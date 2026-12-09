/**
 * Pure A–B loop decisions, kept separate from the controller so the boundary
 * arithmetic is unit-tested without a browser.
 */

export interface LoopRegion {
  startSec: number;
  endSec: number;
}

export type Repeat = number | 'infinite';

export interface LoopSettings {
  region: LoopRegion | null;
  enabled: boolean;
  /** How many passes before stopping. */
  repeat: Repeat;
  /** Pause between passes, seconds. 0 = seamless. */
  restSec: number;
  /** Play a count-in before each pass (needs a beat grid; otherwise a silent beat-less wait is skipped). */
  countIn: boolean;
}

export const DEFAULT_LOOP: LoopSettings = {
  region: null,
  enabled: false,
  repeat: 'infinite',
  restSec: 0,
  countIn: false,
};

/** Shorter loops than this cannot be played reliably by any browser's seek. */
export const MIN_LOOP_SEC = 0.15;

/** Orders the two points, clamps to the media and enforces a minimum length. Null when impossible. */
export function normalizeRegion(a: number, b: number, durationSec: number): LoopRegion | null {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const max = durationSec > 0 ? durationSec : Number.MAX_SAFE_INTEGER;
  let start = Math.max(0, Math.min(a, b));
  let end = Math.min(max, Math.max(a, b));
  // 60 - 59.85 is 0.1499999…: compare with a tolerance or a valid loop at the very end is rejected.
  const EPS = 1e-9;
  if (end - start < MIN_LOOP_SEC - EPS) {
    end = Math.min(max, start + MIN_LOOP_SEC);
    if (end - start < MIN_LOOP_SEC - EPS) start = Math.max(0, end - MIN_LOOP_SEC);
    if (end - start < MIN_LOOP_SEC - EPS) return null;
  }
  return { startSec: start, endSec: end };
}

export function isInside(timeSec: number, region: LoopRegion, toleranceSec = 0): boolean {
  return timeSec >= region.startSec - toleranceSec && timeSec < region.endSec + toleranceSec;
}

/**
 * Should the playhead wrap now?
 *
 * We are polled once per display frame, so by the time we look, the playhead may
 * already be up to one tick past B. To keep the audible overshoot small we wrap
 * slightly early: when the next tick would land past B. `tickSec` is the wall-clock
 * polling interval; multiplied by the rate it is how much media time one tick covers.
 *
 * The playhead must have been inside the region on the previous tick. That is what
 * lets a user deliberately seek past B and keep watching.
 */
export function shouldWrap(args: {
  timeSec: number;
  wasInside: boolean;
  region: LoopRegion;
  rate: number;
  tickSec: number;
}): boolean {
  const { timeSec, wasInside, region, rate, tickSec } = args;
  if (!wasInside) return false;
  const lookahead = Math.min(0.05, Math.max(0, tickSec * Math.abs(rate) * 0.5));
  return timeSec >= region.endSec - lookahead;
}

export function remainingPasses(repeat: Repeat, done: number): number | 'infinite' {
  if (repeat === 'infinite') return 'infinite';
  return Math.max(0, repeat - done);
}

/** After a pass completes: keep looping, or stop because the requested count is reached. */
export function afterPass(repeat: Repeat, doneIncludingThis: number): 'again' | 'finished' {
  if (repeat === 'infinite') return 'again';
  return doneIncludingThis >= repeat ? 'finished' : 'again';
}

/** Moves one edge of a region, keeping the minimum length and the media bounds. */
export function moveEdge(region: LoopRegion, edge: 'start' | 'end', toSec: number, durationSec: number): LoopRegion {
  const max = durationSec > 0 ? durationSec : Number.MAX_SAFE_INTEGER;
  if (edge === 'start') {
    const start = Math.max(0, Math.min(toSec, region.endSec - MIN_LOOP_SEC));
    return { startSec: start, endSec: region.endSec };
  }
  const end = Math.min(max, Math.max(toSec, region.startSec + MIN_LOOP_SEC));
  return { startSec: region.startSec, endSec: end };
}

/** Slides a region without changing its length. */
export function slideRegion(region: LoopRegion, deltaSec: number, durationSec: number): LoopRegion {
  const length = region.endSec - region.startSec;
  const max = durationSec > 0 ? durationSec : Number.MAX_SAFE_INTEGER;
  const start = Math.max(0, Math.min(region.startSec + deltaSec, max - length));
  return { startSec: start, endSec: start + length };
}
