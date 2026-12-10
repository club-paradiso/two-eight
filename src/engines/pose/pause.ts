/**
 * Cooperative pause for long analyses: the worker loop awaits `wait()` between frames.
 */
import { PoseAbortError } from './errors';

export interface PauseSignal {
  readonly paused: boolean;
  /** Resolves immediately when running, else when resumed. Rejects with an AbortError if `signal` aborts. */
  wait(signal?: AbortSignal): Promise<void>;
}

export interface PauseController extends PauseSignal {
  pause(): void;
  resume(): void;
  /** Subscribe to pause/resume changes. Returns the unsubscribe function. */
  subscribe(listener: (paused: boolean) => void): () => void;
}

export function createPauseController(initiallyPaused = false): PauseController {
  let paused = initiallyPaused;
  let waiters: Array<() => void> = [];
  const listeners = new Set<(paused: boolean) => void>();

  const notify = () => {
    for (const listener of Array.from(listeners)) listener(paused);
  };

  return {
    get paused() {
      return paused;
    },
    pause() {
      if (paused) return;
      paused = true;
      notify();
    },
    resume() {
      if (!paused) return;
      paused = false;
      const pending = waiters;
      waiters = [];
      for (const wake of pending) wake();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    wait(signal) {
      if (signal?.aborted) return Promise.reject(new PoseAbortError());
      if (!paused) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          waiters = waiters.filter((w) => w !== wake);
          reject(new PoseAbortError());
        };
        const wake = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        waiters.push(wake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}
