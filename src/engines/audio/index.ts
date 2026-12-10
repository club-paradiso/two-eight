/**
 * Audio engine: waveform peaks, tempo / beat / eight-count analysis, structure boundaries.
 *
 * Pure functions (`mixToMono`, `computePeaks`, `analyzeBeats`) run anywhere — browser main
 * thread, Web Worker, Node — and are synchronous. `analyzeAudioInWorker` runs the whole job
 * in a dedicated module worker, or in small slices on the calling thread where Workers are
 * unavailable.
 *
 * Feed a `BeatAnalysis` to `gridFromDetection` (src/engines/counts/grid.ts) with a
 * `downbeatCandidates[i].beatIndex` as the anchor to get an eight-count grid.
 */
import { createAbortError } from './abort';
import { audioAnalysisTask } from './pipeline';
import type { AnalyzeRequest, WorkerResponse } from './protocol';
import { transferableBuffers } from './protocol';
import { runTaskChunked } from './task';
import type { AudioAnalysisResult } from './types';

export { ABORT_ERROR_NAME, AudioAbortError, createAbortError, isAbortError } from './abort';
export { analyzeBeats } from './analyze';
export { computePeaks, DEFAULT_PEAKS_PER_SECOND, mixToMono, peaksForColumns } from './peaks';
export type {
  AnalyzeOptions,
  AudioAnalysisResult,
  BeatAnalysis,
  DownbeatCandidate,
  SectionBoundary,
  TempoCandidate,
  WaveformPeaks,
} from './types';

export interface AnalyzeInWorkerOptions {
  /** Aborting rejects the promise with an `AudioAbortError` and terminates the worker. */
  signal?: AbortSignal;
  /** Called with 0..1 (at most every 0.5 %, monotonic). */
  onProgress?: (progress: number) => void;
}

function createWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    // Written literally so bundlers (Turbopack, webpack) emit the worker as its own chunk.
    return new Worker(new URL('./audio.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * Downmix + `computePeaks` + `analyzeBeats`, off the main thread.
 *
 * The channel buffers are TRANSFERRED to the worker: once the worker has started, the passed
 * Float32Arrays are detached (length 0) on the calling side. Pass copies if you still need
 * the samples (e.g. `AudioBuffer.getChannelData(c).slice()`).
 *
 * Fallback: when `Worker` does not exist, constructing it throws, or the worker script fails
 * to load, the same job runs on the calling thread in ~16 ms slices that yield to the event
 * loop between them (nothing is transferred then). The page stays responsive, but the job
 * takes longer than in a worker.
 *
 * Rejects with an `AudioAbortError` (name 'AbortError') when `signal` aborts, with the
 * engine's own error (e.g. RangeError for an invalid sample rate) otherwise.
 */
export function analyzeAudioInWorker(
  channels: Float32Array[],
  sampleRate: number,
  options: AnalyzeInWorkerOptions = {},
): Promise<AudioAnalysisResult> {
  const { signal, onProgress } = options;

  return new Promise<AudioAnalysisResult>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(createAbortError());
      return;
    }

    const runOnThisThread = (): void => {
      runTaskChunked(audioAnalysisTask(channels, sampleRate), {
        onProgress,
        shouldAbort: () => signal?.aborted === true,
      }).then(resolve, (error: unknown) => reject(toError(error)));
    };

    const worker = createWorker();
    if (worker === null) {
      runOnThisThread();
      return;
    }

    let jobSent = false;
    let settled = false;

    const release = (): void => {
      signal?.removeEventListener('abort', onAbort);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onMessageError);
      worker.terminate();
    };
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      release();
      finish();
    };

    function onAbort(): void {
      settle(() => reject(createAbortError()));
    }

    function sendJob(target: Worker): void {
      const request: AnalyzeRequest = { type: 'analyze', channels, sampleRate };
      const transfer = transferableBuffers(channels);
      try {
        target.postMessage(request, transfer);
      } catch {
        // A buffer that cannot be transferred (e.g. one that backs a WebAssembly memory) is
        // copied instead. Detached buffers make this throw too, and that error is reported.
        target.postMessage(request);
      }
    }

    function onMessage(event: MessageEvent<WorkerResponse>): void {
      const response = event.data;
      switch (response.type) {
        case 'ready':
          if (!jobSent && !settled) {
            jobSent = true;
            try {
              sendJob(worker as Worker);
            } catch (error) {
              settle(() => reject(toError(error)));
            }
          }
          break;
        case 'progress':
          if (!settled) onProgress?.(response.progress);
          break;
        case 'result':
          settle(() => resolve(response.result));
          break;
        case 'error':
          settle(() => {
            const error = new Error(response.message);
            error.name = response.name;
            reject(response.name === 'AbortError' ? createAbortError(response.message) : error);
          });
          break;
      }
    }

    function onError(event: Event): void {
      if (settled) return;
      if (!jobSent) {
        // The worker never came up (blocked script, no module-worker support, bundling issue).
        // The audio has not been transferred, so do the work here instead.
        settled = true;
        release();
        runOnThisThread();
        return;
      }
      // Load failures arrive as a plain Event, script errors as an ErrorEvent with a message.
      const detail = (event as { message?: unknown }).message;
      const message = typeof detail === 'string' && detail !== '' ? detail : 'Audio analysis worker failed';
      settle(() => reject(new Error(message)));
    }

    function onMessageError(): void {
      settle(() => reject(new Error('Audio analysis worker sent an unreadable message')));
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onMessageError);
  });
}
