/**
 * Pure decisions behind the camera and compare views (no React, no DOM), so they are unit-tested.
 */
import { alignmentFromCapture } from '@/engines/recording/alignment';
import type { StopReason } from '@/engines/recording/recorder';
import type { SourceRecord } from '@/lib/types';

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export type CompanionLayoutPreference = 'auto' | 'side' | 'stacked' | 'pip';
export type CompanionLayout = 'side' | 'stacked' | 'pip';

/**
 * `auto` puts the second video beside the reference when there is width for two (desktop, phone
 * in landscape) and under it on a phone held upright.
 */
export function resolveLayout(preference: CompanionLayoutPreference, screen: { wide: boolean; landscape: boolean }): CompanionLayout {
  if (preference !== 'auto') return preference;
  return screen.wide || screen.landscape ? 'side' : 'stacked';
}

/* ------------------------------------------------------------------ */
/* Capture alignment                                                   */
/* ------------------------------------------------------------------ */

export interface ReferenceSample {
  /** Reference media time (s). */
  timeSec: number;
  /** performance.now() when it was read. */
  perfMs: number;
  rate: number;
  /** The reference was actually advancing (not paused, not in a count-in or rest gap). */
  advancing: boolean;
}

/**
 * The capture offset (recordingTime = referenceTime + offset) can only be measured from a sample
 * taken while the reference was advancing. Until then the take has no alignment: null.
 */
export function captureOffset(recorderStartPerfMs: number, sample: ReferenceSample): number | null {
  if (!sample.advancing || !(sample.rate > 0)) return null;
  if (![recorderStartPerfMs, sample.perfMs, sample.timeSec].every(Number.isFinite)) return null;
  // Extrapolating back from a sample taken after the start assumes the reference ran the whole
  // time; that holds when it was already playing. When it started later (count-in), the
  // recording time at the sample is still exact: offset = recTime(sample) - refTime(sample).
  const recordingTimeAtSample = (sample.perfMs - recorderStartPerfMs) / 1000;
  if (recordingTimeAtSample >= 0) {
    // Equivalent to alignmentFromCapture at rate 1; at other rates it is exact at this sample.
    return recordingTimeAtSample - sample.timeSec;
  }
  return alignmentFromCapture({
    referenceMediaTimeAtStart: sample.timeSec,
    referenceTimeSampledAtPerfMs: sample.perfMs,
    recorderStartPerfMs,
    playbackRate: sample.rate,
  }).alignOffsetSec;
}

/* ------------------------------------------------------------------ */
/* Follower sync (Compare)                                             */
/* ------------------------------------------------------------------ */

export interface FollowerState {
  currentTime: number;
  paused: boolean;
  playbackRate: number;
  durationSec: number;
}

export interface FollowerCommand {
  /** Where the take should be, in its own time. */
  target: number;
  /** The reference is at a moment the take did not record. */
  outOfRange: boolean;
  seekTo?: number;
  play?: boolean;
  pause?: boolean;
  rate?: number;
}

/** Drift tolerated while both play (larger: seeking a <video> stutters); while paused, frame-tight. */
export const PLAYING_DRIFT_SEC = 0.15;
export const PAUSED_DRIFT_SEC = 0.02;

/**
 * Keeps the take on the reference's clock: takeTime = referenceTime + alignOffsetSec, at the
 * reference's rate. Seeks only when the drift is noticeable.
 */
export function followerCommand(
  reference: { timeSec: number; playing: boolean; rate: number },
  alignOffsetSec: number,
  follower: FollowerState,
): FollowerCommand {
  const target = reference.timeSec + alignOffsetSec;
  const duration = Number.isFinite(follower.durationSec) && follower.durationSec > 0 ? follower.durationSec : Number.POSITIVE_INFINITY;
  const outOfRange = target < 0 || target > duration;
  const command: FollowerCommand = { target, outOfRange };
  if (outOfRange) {
    if (!follower.paused) command.pause = true;
    const edge = target < 0 ? 0 : Number.isFinite(duration) ? duration : follower.currentTime;
    if (Math.abs(follower.currentTime - edge) > PAUSED_DRIFT_SEC) command.seekTo = edge;
    return command;
  }
  const drift = Math.abs(follower.currentTime - target);
  if (reference.playing) {
    if (follower.paused) command.play = true;
    if (Math.abs(follower.playbackRate - reference.rate) > 1e-3) command.rate = reference.rate;
    if (drift > PLAYING_DRIFT_SEC || follower.paused) command.seekTo = target;
  } else {
    if (!follower.paused) command.pause = true;
    if (drift > PAUSED_DRIFT_SEC) command.seekTo = target;
  }
  return command;
}

/* ------------------------------------------------------------------ */
/* Takes                                                               */
/* ------------------------------------------------------------------ */

/** Practice takes for a reference, newest first. Takes without a reference are listed after. */
export function takesFor(sources: readonly SourceRecord[], referenceId: string): SourceRecord[] {
  const takes = sources.filter((s) => s.kind === 'recording' && !s.deletedAt);
  const rank = (s: SourceRecord) => (s.referenceSourceId === referenceId ? 0 : 1);
  return takes.sort((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt);
}

/** Number for the next default "Take n" title in a project. */
export function nextTakeNumber(sources: readonly SourceRecord[]): number {
  return sources.filter((s) => s.kind === 'recording' && !s.deletedAt).length + 1;
}

/** Clamp for manual offset nudges (a take cannot be more than an hour off its reference). */
export function nudgeOffset(offsetSec: number, deltaSec: number): number {
  const next = Math.round((offsetSec + deltaSec) * 1000) / 1000;
  return Math.max(-3600, Math.min(3600, next));
}

/** Which stop reasons need explaining to the user (a plain Stop does not). */
export function stopNeedsExplaining(reason: StopReason): boolean {
  return reason !== 'user';
}
