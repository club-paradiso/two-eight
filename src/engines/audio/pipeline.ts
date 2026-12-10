/**
 * The full job a worker (or the fallback on the calling thread) performs:
 * downmix → waveform peaks → beat analysis.
 */
import { analyzeBeatsTask } from './analyze';
import { computePeaksTask, mixToMonoTask } from './peaks';
import type { Task } from './task';
import { stage } from './task';
import type { AudioAnalysisResult } from './types';

/** Share of the progress bar given to downmix + peaks; the rest belongs to beat analysis. */
const PREPARATION_SHARE = 0.05;

export function* audioAnalysisTask(channels: readonly Float32Array[], sampleRate: number): Task<AudioAnalysisResult> {
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate)) {
    throw new RangeError(`analyzeAudio: invalid sampleRate ${sampleRate}`);
  }
  const mono = yield* stage(mixToMonoTask(channels), 0, PREPARATION_SHARE / 2);
  const peaks = yield* stage(computePeaksTask(mono, sampleRate), PREPARATION_SHARE / 2, PREPARATION_SHARE);
  const beats = yield* stage(analyzeBeatsTask(mono, sampleRate), PREPARATION_SHARE, 1);
  return { peaks, beats };
}
