/**
 * Worker-side request handling, kept free of worker globals so it can be unit-tested in Node.
 */
import { audioAnalysisTask } from './pipeline';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { resultTransferables } from './protocol';
import { runTask } from './task';

export type PostResponse = (response: WorkerResponse, transfer?: Transferable[]) => void;

export function handleWorkerRequest(request: WorkerRequest, post: PostResponse): void {
  if (request.type !== 'analyze') return;
  try {
    const result = runTask(audioAnalysisTask(request.channels, request.sampleRate), {
      onProgress: (progress) => post({ type: 'progress', progress }),
    });
    post({ type: 'result', result }, resultTransferables(result));
  } catch (error) {
    post({
      type: 'error',
      name: error instanceof Error ? error.name : 'Error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
