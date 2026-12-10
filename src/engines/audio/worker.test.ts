import { afterEach, describe, expect, it, vi } from 'vitest';

import { AudioAbortError, isAbortError } from './abort';
import { analyzeAudioInWorker } from './index';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { runTask, runTaskChunked } from './task';
import type { Task } from './task';
import { accentedClickTrack } from './test-signals';
import { handleWorkerRequest } from './worker-handler';

function* countTo(n: number): Task<number> {
  for (let i = 1; i <= n; i++) yield i / n;
  return n;
}

describe('task drivers', () => {
  it('runTask returns the result and throws AudioAbortError when asked', () => {
    expect(runTask(countTo(10))).toBe(10);
    let calls = 0;
    expect(() => runTask(countTo(10), { shouldAbort: () => ++calls > 3 })).toThrow(AudioAbortError);
  });

  it('runTaskChunked yields to the host between slices', async () => {
    let clock = 0;
    let yields = 0;
    const result = await runTaskChunked(
      (function* () {
        for (let i = 0; i < 10; i++) {
          clock += 5; // each step "costs" 5 ms
          yield i / 10;
        }
        return 'done';
      })(),
      { now: () => clock, sliceMs: 12, yieldToHost: async () => void yields++ },
    );
    expect(result).toBe('done');
    expect(yields).toBeGreaterThanOrEqual(3);
  });

  it('runTaskChunked rejects with AudioAbortError', async () => {
    let abort = false;
    const promise = runTaskChunked(countTo(1000), {
      sliceMs: 0,
      shouldAbort: () => abort,
      yieldToHost: async () => {
        abort = true;
      },
    });
    await expect(promise).rejects.toBeInstanceOf(AudioAbortError);
  });
});

describe('handleWorkerRequest', () => {
  it('posts progress, then the result with its buffers as transferables', () => {
    const track = accentedClickTrack({ bpm: 120, durationSec: 12, sampleRate: 22050 });
    const posted: { response: WorkerResponse; transfer?: Transferable[] }[] = [];
    handleWorkerRequest({ type: 'analyze', channels: [track.samples], sampleRate: 22050 }, (response, transfer) =>
      posted.push({ response, transfer }),
    );
    const last = posted[posted.length - 1]!;
    expect(posted.slice(0, -1).every((p) => p.response.type === 'progress')).toBe(true);
    expect(last.response.type).toBe('result');
    if (last.response.type !== 'result') return;
    expect(Math.abs(last.response.result.beats.bpm! - 120)).toBeLessThan(1);
    expect(last.transfer).toContain(last.response.result.peaks.min.buffer);
    expect(last.transfer).toContain(last.response.result.beats.beats.buffer);
  });

  it('reports errors by name and message', () => {
    const posted: WorkerResponse[] = [];
    handleWorkerRequest({ type: 'analyze', channels: [new Float32Array(10)], sampleRate: 0 }, (r) => posted.push(r));
    expect(posted[posted.length - 1]).toEqual({ type: 'error', name: 'RangeError', message: expect.stringContaining('sampleRate') });
    expect(posted.filter((r) => r.type === 'result')).toEqual([]);
  });
});

/** In-process stand-in for a module Worker that runs worker-handler.ts with real transfer semantics. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  static failToLoad = false;
  readonly url: string;
  readonly options: WorkerOptions | undefined;
  terminated = false;
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: URL | string, options?: WorkerOptions) {
    this.url = String(url);
    this.options = options;
    FakeWorker.instances.push(this);
    setTimeout(() => {
      if (FakeWorker.failToLoad) this.emit('error', { type: 'error' });
      else this.emit('message', { data: { type: 'ready' } satisfies WorkerResponse });
    }, 0);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  postMessage(message: WorkerRequest, transfer: Transferable[] = []): void {
    // structuredClone with transfer detaches the sender's buffers, like a real postMessage.
    const received = structuredClone(message, { transfer });
    setTimeout(() => {
      if (this.terminated) return;
      handleWorkerRequest(received, (response, responseTransfer) => {
        const data = structuredClone(response, { transfer: responseTransfer ?? [] });
        setTimeout(() => {
          if (!this.terminated) this.emit('message', { data });
        }, 0);
      });
    }, 0);
  }

  terminate(): void {
    this.terminated = true;
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe('analyzeAudioInWorker', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWorker.instances = [];
    FakeWorker.failToLoad = false;
  });

  it('falls back to chunked main-thread work without Worker, keeping the event loop alive', async () => {
    expect(typeof Worker).toBe('undefined');
    const track = accentedClickTrack({ bpm: 100, durationSec: 30, sampleRate: 44100 });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const progress: number[] = [];
    const result = await analyzeAudioInWorker([track.samples, track.samples.slice()], 44100, {
      onProgress: (p) => progress.push(p),
    });
    clearInterval(timer);
    expect(Math.abs(result.beats.bpm! - 100)).toBeLessThan(1);
    expect(result.peaks.min.length).toBe(3000);
    expect(progress[progress.length - 1]).toBe(1);
    expect(ticks).toBeGreaterThan(3); // timers ran while the analysis was in progress
    expect(track.samples.length).toBeGreaterThan(0); // nothing was transferred
  });

  it('rejects promptly with an AbortError in the fallback', async () => {
    const track = accentedClickTrack({ bpm: 100, durationSec: 60, sampleRate: 44100 });
    const controller = new AbortController();
    const promise = analyzeAudioInWorker([track.samples], 44100, { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    const started = performance.now();
    const error = await promise.catch((e: unknown) => e);
    expect(isAbortError(error)).toBe(true);
    expect(performance.now() - started).toBeLessThan(400);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(analyzeAudioInWorker([new Float32Array(10)], 44100, { signal: controller.signal })).rejects.toBeInstanceOf(
      AudioAbortError,
    );
  });

  it('uses a module worker: handshake, transferred buffers, progress, result, terminate', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const track = accentedClickTrack({ bpm: 128, durationSec: 20, sampleRate: 44100 });
    const progress: number[] = [];
    const result = await analyzeAudioInWorker([track.samples], 44100, { onProgress: (p) => progress.push(p) });
    const worker = FakeWorker.instances[0]!;
    expect(worker.url).toMatch(/audio\.worker\.ts$/);
    expect(worker.options).toEqual({ type: 'module' });
    expect(track.samples.length).toBe(0); // transferred → detached
    expect(Math.abs(result.beats.bpm! - 128)).toBeLessThan(1);
    expect(progress.length).toBeGreaterThan(10);
    expect(worker.terminated).toBe(true);
  });

  it('terminates the worker and rejects on abort', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const track = accentedClickTrack({ bpm: 128, durationSec: 20, sampleRate: 44100 });
    const controller = new AbortController();
    const promise = analyzeAudioInWorker([track.samples], 44100, { signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(AudioAbortError);
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
  });

  it('falls back to the main thread when the worker script fails to load', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.failToLoad = true;
    const track = accentedClickTrack({ bpm: 90, durationSec: 20, sampleRate: 44100 });
    const result = await analyzeAudioInWorker([track.samples], 44100);
    expect(Math.abs(result.beats.bpm! - 90)).toBeLessThan(1);
    expect(track.samples.length).toBeGreaterThan(0);
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
  });
});
