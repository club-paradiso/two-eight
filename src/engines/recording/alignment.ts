/**
 * Alignment of a practice take against the reference video.
 *
 * Convention (SourceRecord.alignOffsetSec): recordingTime = referenceTime + alignOffsetSec.
 * A take started while the reference was at 12.5 s therefore has alignOffsetSec = -12.5.
 *
 * The capture-time estimate is exact about the clocks but blind to device latency (camera
 * and microphone pipelines deliver frames 50–200 ms late). When the music was audible in
 * the room, `estimateAudioOffset` measures the real offset; `chooseAlignment` decides which
 * one to keep.
 */

export interface CaptureTiming {
  /** The reference player's media time (s), read at `referenceTimeSampledAtPerfMs`. */
  referenceMediaTimeAtStart: number;
  /** `RecorderStartInfo.startedAtPerfMs`: when the recorder really started. */
  recorderStartPerfMs: number;
  /** `performance.now()` when the reference time was read (ideally from requestVideoFrameCallback). */
  referenceTimeSampledAtPerfMs: number;
  /** Reference playback rate; use 0 (or `playing: false`) when the reference was paused. */
  playbackRate: number;
  /** Default true. */
  playing?: boolean;
}

export interface CaptureAlignment {
  /** For `SourceRecord.alignOffsetSec` (exact over the whole take only when `constantOffset`). */
  alignOffsetSec: number;
  /** Reference media time at the recording's t = 0. */
  referenceTimeAtStartSec: number;
  /** Reference seconds per recording second. */
  playbackRate: number;
  /** True at rate 1 (or a paused reference): one offset maps the whole take. */
  constantOffset: boolean;
  /** |recorder start − sample| in ms: extrapolation distance, a precision hint. */
  sampleGapMs: number;
}

function finite(name: string, value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite number, got ${value}`);
  return value;
}

export function alignmentFromCapture(timing: CaptureTiming): CaptureAlignment {
  const reference = finite('referenceMediaTimeAtStart', timing.referenceMediaTimeAtStart);
  const startPerf = finite('recorderStartPerfMs', timing.recorderStartPerfMs);
  const samplePerf = finite('referenceTimeSampledAtPerfMs', timing.referenceTimeSampledAtPerfMs);
  const rate = timing.playing === false ? 0 : finite('playbackRate', timing.playbackRate);
  if (rate < 0) throw new RangeError(`playbackRate must not be negative, got ${rate}`);
  const gapMs = startPerf - samplePerf;
  const referenceTimeAtStartSec = Math.max(0, reference + (gapMs / 1000) * rate);
  return {
    alignOffsetSec: -referenceTimeAtStartSec,
    referenceTimeAtStartSec,
    playbackRate: rate,
    constantOffset: rate === 1 || rate === 0,
    sampleGapMs: Math.abs(gapMs),
  };
}

/**
 * Recording time showing what the reference showed at `referenceTimeSec`, assuming the
 * reference played continuously at a constant rate during the take (no loop, no seek).
 * With a paused reference every reference time maps to the start (rate 0 has no inverse).
 */
export function recordingTimeForReference(referenceTimeSec: number, alignment: Pick<CaptureAlignment, 'referenceTimeAtStartSec' | 'playbackRate'>): number {
  if (alignment.playbackRate <= 0) return 0;
  return (referenceTimeSec - alignment.referenceTimeAtStartSec) / alignment.playbackRate;
}

export function referenceTimeForRecording(recordingTimeSec: number, alignment: Pick<CaptureAlignment, 'referenceTimeAtStartSec' | 'playbackRate'>): number {
  return alignment.referenceTimeAtStartSec + recordingTimeSec * alignment.playbackRate;
}

export interface AlignmentChoice {
  alignOffsetSec: number;
  alignOrigin: 'capture' | 'auto';
  /** Why the audio estimate was not used, when it was not. */
  rejected?: 'no-estimate' | 'low-confidence' | 'too-far';
}

/**
 * Keeps the capture offset unless the audio estimate is confident and plausible: within
 * `maxDeviationSec` of the capture value (a real latency is well under a second; a far-off
 * peak is a repeated bar of music, not the true offset).
 */
export function chooseAlignment(
  captureOffsetSec: number,
  audio: { offsetSec: number | null; confidence: number } | null,
  options: { minConfidence?: number; maxDeviationSec?: number } = {},
): AlignmentChoice {
  const minConfidence = options.minConfidence ?? 0.5;
  const maxDeviationSec = options.maxDeviationSec ?? 1;
  if (!audio || audio.offsetSec === null || !Number.isFinite(audio.offsetSec)) {
    return { alignOffsetSec: captureOffsetSec, alignOrigin: 'capture', rejected: 'no-estimate' };
  }
  if (!(audio.confidence >= minConfidence)) return { alignOffsetSec: captureOffsetSec, alignOrigin: 'capture', rejected: 'low-confidence' };
  if (Math.abs(audio.offsetSec - captureOffsetSec) > maxDeviationSec) {
    return { alignOffsetSec: captureOffsetSec, alignOrigin: 'capture', rejected: 'too-far' };
  }
  return { alignOffsetSec: audio.offsetSec, alignOrigin: 'auto' };
}
