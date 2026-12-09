import { Emitter } from '@/lib/util';
import type {
  FrameStepInfo,
  PlaybackStatus,
  SourceCapabilities,
  SourceError,
  SourceEvents,
  VideoSource,
} from '@/engines/video-source/types';
import { STANDARD_RATES, nearestRate } from '@/engines/video-source/types';
import type { Scheduler } from './controller';

/**
 * Deterministic clock + frame scheduler for tests. `advance(ms)` runs every
 * animation frame and timer that falls inside the window, in order.
 */
export class FakeScheduler implements Scheduler {
  private time = 0;
  private nextHandle = 1;
  private rafs = new Map<number, () => void>();
  private timers = new Map<number, { at: number; cb: () => void }>();
  frameMs = 1000 / 60;

  now(): number {
    return this.time;
  }
  raf(cb: () => void): number {
    const handle = this.nextHandle++;
    this.rafs.set(handle, cb);
    return handle;
  }
  cancelRaf(handle: number): void {
    this.rafs.delete(handle);
  }
  setTimeout(cb: () => void, ms: number): number {
    const handle = this.nextHandle++;
    this.timers.set(handle, { at: this.time + ms, cb });
    return handle;
  }
  clearTimeout(handle: number): void {
    this.timers.delete(handle);
  }

  /** Advances wall time, firing frames every `frameMs` and due timers. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    while (this.time < end - 1e-9) {
      const step = Math.min(this.frameMs, end - this.time);
      this.time += step;
      for (const [handle, timer] of Array.from(this.timers)) {
        if (timer.at <= this.time + 1e-9) {
          this.timers.delete(handle);
          timer.cb();
        }
      }
      const frames = Array.from(this.rafs.values());
      this.rafs.clear();
      for (const frame of frames) frame();
      // Let awaited promises inside the controller settle between frames.
      await Promise.resolve();
      await Promise.resolve();
    }
  }
}

/** An in-memory VideoSource whose media clock follows the FakeScheduler. */
export class FakeSource implements VideoSource {
  readonly kind = 'local' as const;
  private events = new Emitter<SourceEvents>();
  private status: PlaybackStatus = 'ready';
  private baseTime = 0;
  private baseWall = 0;
  private rate = 1;
  private volume = 1;
  private muted = false;
  seeks: number[] = [];
  playCalls = 0;
  pauseCalls = 0;
  destroyed = false;
  discreteRates: number[] | null = null;
  private error: SourceError | null = null;

  constructor(
    private readonly scheduler: FakeScheduler,
    private duration = 60,
  ) {}

  getCapabilities(): SourceCapabilities {
    return {
      frameAccess: true,
      audioAnalysis: true,
      visualTransform: true,
      rates: this.discreteRates ?? [...STANDARD_RATES],
      continuousRate: this.discreteRates === null,
      preservesPitch: true,
      volumeControl: true,
      offline: true,
      exportable: true,
      seekPrecision: 'frame',
    };
  }
  async mount(): Promise<void> {}
  destroy(): void {
    this.destroyed = true;
  }
  private setStatus(next: PlaybackStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.events.emit('status', next);
  }
  async play(): Promise<void> {
    this.playCalls += 1;
    if (this.status === 'playing') return;
    if (this.status === 'ended') this.baseTime = 0;
    this.baseWall = this.scheduler.now();
    this.setStatus('playing');
  }
  pause(): void {
    this.pauseCalls += 1;
    if (this.status !== 'playing') return;
    this.baseTime = this.getCurrentTime();
    this.setStatus('paused');
  }
  seek(timeSec: number): void {
    const target = Math.min(this.duration, Math.max(0, timeSec));
    this.seeks.push(target);
    this.baseTime = target;
    this.baseWall = this.scheduler.now();
    if (this.status === 'ended') this.setStatus('paused');
    this.events.emit('seeked', target);
  }
  getCurrentTime(): number {
    if (this.status !== 'playing') return this.baseTime;
    const t = this.baseTime + ((this.scheduler.now() - this.baseWall) / 1000) * this.rate;
    if (t >= this.duration) {
      this.baseTime = this.duration;
      // `ended` is delivered asynchronously by real players; emulate on the next read.
      queueMicrotask(() => this.setStatus('ended'));
      return this.duration;
    }
    return t;
  }
  getDuration(): number {
    return this.duration;
  }
  getStatus(): PlaybackStatus {
    return this.status;
  }
  getError(): SourceError | null {
    return this.error;
  }
  getRate(): number {
    return this.rate;
  }
  setRate(rate: number): number {
    this.baseTime = this.getCurrentTime();
    this.baseWall = this.scheduler.now();
    this.rate = nearestRate(rate, this.getCapabilities());
    this.events.emit('rate', this.rate);
    return this.rate;
  }
  setPreservePitch(): void {}
  getVolume(): number {
    return this.volume;
  }
  setVolume(volume: number): void {
    this.volume = volume;
  }
  isMuted(): boolean {
    return this.muted;
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
  }
  getFrameStep(): FrameStepInfo {
    return { mode: 'measured', frameDurationSec: 1 / 30 };
  }
  getNaturalSize() {
    return { width: 1280, height: 720 };
  }
  getVideoElement(): HTMLVideoElement | null {
    return null;
  }
  on<K extends keyof SourceEvents>(event: K, handler: (payload: SourceEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }
  /** Test helper: simulate a decode failure mid-playback. */
  failWith(error: SourceError): void {
    this.status = 'error';
    this.error = error;
    this.events.emit('error', error);
    this.events.emit('status', 'error');
  }
}
