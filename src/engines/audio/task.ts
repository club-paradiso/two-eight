/**
 * Cooperative tasks: how the same analysis code runs synchronously (Node, inside the Worker)
 * or in slices on a busy main thread (the fallback when Workers are unavailable).
 *
 * Every long-running stage is a generator that `yield`s its own progress (0..1) at safe
 * points — between blocks of a few milliseconds of work, never inside the numeric kernels.
 * A driver decides what happens at each yield: check for cancellation, report progress and,
 * in the chunked driver, hand the thread back to the event loop when the slice is used up.
 */
import { createAbortError } from './abort';

/** Yields progress 0..1 (monotonic within one task); returns the stage's result. */
export type Task<T> = Generator<number, T, void>;

export interface TaskHooks {
  /** Called with overall progress 0..1, at most every 0.5 %, monotonic, ending with 1 on success. */
  onProgress?: (progress: number) => void;
  /** Checked at every yield; when it returns true the driver throws an `AudioAbortError`. */
  shouldAbort?: () => boolean;
}

/** Runs `task` as a sub-stage: its 0..1 progress is mapped onto [from, to]. Use with `yield*`. */
export function* stage<T>(task: Task<T>, from: number, to: number): Task<T> {
  const span = to - from;
  for (;;) {
    const step = task.next();
    if (step.done === true) return step.value;
    yield from + span * step.value;
  }
}

/** Throttles progress to visible steps (>= 0.5 %) and keeps it monotonic. */
class ProgressForwarder {
  private last = -1;

  constructor(private readonly onProgress: ((progress: number) => void) | undefined) {}

  report(progress: number): void {
    if (this.onProgress === undefined) return;
    const clamped = progress < 0 ? 0 : progress > 1 ? 1 : progress;
    if (clamped <= this.last) return;
    if (clamped < 1 && clamped - this.last < 0.005) return;
    this.last = clamped;
    this.onProgress(clamped);
  }
}

/** Runs a task to completion on the calling thread. Throws `AudioAbortError` when aborted. */
export function runTask<T>(task: Task<T>, hooks: TaskHooks = {}): T {
  const { shouldAbort } = hooks;
  const progress = new ProgressForwarder(hooks.onProgress);
  if (shouldAbort?.() === true) throw createAbortError();
  progress.report(0);
  for (;;) {
    const step = task.next();
    if (step.done === true) {
      progress.report(1);
      return step.value;
    }
    if (shouldAbort?.() === true) throw createAbortError();
    progress.report(step.value);
  }
}

interface HostYield {
  yield: () => Promise<void>;
  dispose: () => void;
}

/**
 * Lets the event loop run (input, rendering, timers) before continuing: `scheduler.yield()`
 * where it exists, else `setTimeout(0)`. (A MessageChannel round trip was tried; in Node it
 * starved timers, so it is not used.) Browsers clamp nested timers to ~4 ms, which with
 * 16 ms slices costs the fallback about a fifth of its speed.
 */
function createHostYield(): HostYield {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof scheduler?.yield === 'function') {
    return { yield: () => scheduler.yield!(), dispose: () => {} };
  }
  return { yield: () => new Promise<void>((resolve) => setTimeout(resolve, 0)), dispose: () => {} };
}

export interface ChunkedTaskOptions extends TaskHooks {
  /** Work per slice before yielding to the event loop, in ms. Default 16. */
  sliceMs?: number;
  /** Clock (ms). Default `performance.now`. */
  now?: () => number;
  /** How to give the thread back between slices. Default: see `createHostYield`. */
  yieldToHost?: () => Promise<void>;
}

/**
 * Runs a task on the calling thread in slices of about `sliceMs`, yielding to the event loop
 * between slices so the page stays responsive. Rejects with `AudioAbortError` when aborted
 * (checked at every yield of the task and after every slice).
 */
export async function runTaskChunked<T>(task: Task<T>, options: ChunkedTaskOptions = {}): Promise<T> {
  const { shouldAbort } = options;
  const sliceMs = options.sliceMs ?? 16;
  const now = options.now ?? (() => performance.now());
  const host: HostYield =
    options.yieldToHost !== undefined ? { yield: options.yieldToHost, dispose: () => {} } : createHostYield();
  const progress = new ProgressForwarder(options.onProgress);
  try {
    if (shouldAbort?.() === true) throw createAbortError();
    progress.report(0);
    let sliceStart = now();
    for (;;) {
      const step = task.next();
      if (step.done === true) {
        progress.report(1);
        return step.value;
      }
      if (shouldAbort?.() === true) throw createAbortError();
      progress.report(step.value);
      if (now() - sliceStart >= sliceMs) {
        await host.yield();
        if (shouldAbort?.() === true) throw createAbortError();
        sliceStart = now();
      }
    }
  } finally {
    host.dispose();
  }
}
