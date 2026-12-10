/**
 * Messages exchanged between `analyzeAudioInWorker` (page) and `audio.worker.ts`.
 *
 * Handshake: the worker announces `ready` once its script has loaded; only then does the
 * page send the job and transfer the channel buffers. If the worker never loads, the page
 * still owns the audio and can run the analysis itself. Cancellation terminates the worker,
 * so there is no abort message. One worker runs exactly one job.
 */
import type { AudioAnalysisResult } from './types';

export interface AnalyzeRequest {
  type: 'analyze';
  channels: Float32Array[];
  sampleRate: number;
}

export type WorkerRequest = AnalyzeRequest;

export type WorkerResponse =
  | { type: 'ready' }
  | { type: 'progress'; progress: number }
  | { type: 'result'; result: AudioAnalysisResult }
  | { type: 'error'; name: string; message: string };

/** Unique transferable ArrayBuffers behind a set of typed arrays (shared memory is skipped). */
export function transferableBuffers(arrays: readonly ArrayBufferView[]): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const array of arrays) {
    const buffer = array.buffer;
    if (buffer instanceof ArrayBuffer && buffer.byteLength > 0) buffers.add(buffer);
  }
  return [...buffers];
}

/** Buffers of a result that can be moved instead of copied when it is posted. */
export function resultTransferables(result: AudioAnalysisResult): ArrayBuffer[] {
  return transferableBuffers([result.peaks.min, result.peaks.max, result.beats.beats]);
}
