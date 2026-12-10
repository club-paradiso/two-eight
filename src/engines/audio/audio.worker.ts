/**
 * Dedicated worker entry: runs the audio analysis pipeline off the main thread.
 * Created by `analyzeAudioInWorker` (index.ts). Cancellation is done by terminating the
 * worker, so there is no abort message.
 */
import type { WorkerRequest, WorkerResponse } from './protocol';
import { handleWorkerRequest } from './worker-handler';

/** The slice of DedicatedWorkerGlobalScope used here (the project compiles with the DOM lib). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  handleWorkerRequest(event.data, (response, transfer) => scope.postMessage(response, transfer));
};

scope.postMessage({ type: 'ready' });
