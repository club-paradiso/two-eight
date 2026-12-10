/**
 * Which media times to visit when analysing a range at a given rate.
 */

export interface SamplingScheduleInput {
  /** Range start, seconds. Default 0. Clamped to [0, duration]. */
  startSec?: number;
  /** Range end (exclusive), seconds. Default = duration. Clamped to [start, duration]. */
  endSec?: number;
  /** Samples per second, > 0. */
  fps: number;
  /** Media duration, seconds. Must be finite (resolve MediaRecorder WebM durations first). */
  durationSec: number;
  /** Safety cap. Default 200 000 (about 3 h at 20 fps). */
  maxFrames?: number;
}

/**
 * Seeking exactly to `duration` shows no new frame in some browsers; the last visited time
 * stays this far before the end.
 */
export const END_GUARD_SEC = 0.001;

/**
 * Times `start + i / fps` (computed per index, so no drift accumulates) that lie in
 * [start, end) and at most `duration - END_GUARD_SEC`. A range shorter than one step still
 * yields its start. Invalid ranges give an empty list; an invalid rate throws.
 */
export function samplingSchedule(input: SamplingScheduleInput): number[] {
  const { fps, durationSec } = input;
  if (!(fps > 0) || !Number.isFinite(fps)) throw new RangeError(`fps must be a positive number (got ${fps})`);
  if (!(durationSec > 0) || !Number.isFinite(durationSec)) return [];
  const start = Math.min(durationSec, Math.max(0, input.startSec ?? 0));
  const end = Math.min(durationSec, Math.max(start, input.endSec ?? durationSec));
  const last = Math.min(end, durationSec - END_GUARD_SEC);
  if (!(end > start) || start > last) return [];
  const maxFrames = input.maxFrames ?? 200_000;
  const count = Math.ceil((end - start) * fps - 1e-9);
  if (count > maxFrames) throw new RangeError(`Range would need ${count} samples (limit ${maxFrames})`);
  const times: number[] = [];
  for (let i = 0; i < Math.max(1, count); i += 1) {
    const t = Math.round((start + i / fps) * 1e6) / 1e6;
    if (t >= end || t > last) break;
    times.push(t);
  }
  return times;
}
