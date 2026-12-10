import { Emitter, clamp } from '@/lib/util';
import type {
  PlaybackStatus,
  SourceCapabilities,
  SourceError,
  VideoSource,
} from '@/engines/video-source/types';
import { stepRate } from '@/engines/video-source/types';
import {
  DEFAULT_LOOP,
  afterPass,
  isInside,
  normalizeRegion,
  shouldWrap,
  type LoopRegion,
  type LoopSettings,
  type Repeat,
} from './loop';

/**
 * The transport. Owns one VideoSource and adds what a dance studio needs on top of
 * "play / pause / seek": precise A–B looping with a pass counter, rests and count-ins
 * between passes, and a per-frame time signal for the count display and timeline.
 *
 * The source decides what is possible; the controller never assumes a capability.
 */

export type GapPhase = 'none' | 'rest' | 'count-in';

export interface PlayerSnapshot {
  status: PlaybackStatus;
  error: SourceError | null;
  durationSec: number;
  rate: number;
  volume: number;
  muted: boolean;
  loop: LoopSettings;
  /** Completed passes of the current loop run. */
  passesDone: number;
  gap: GapPhase;
  /** Whole seconds / beats left in the current gap, for the on-screen countdown. */
  gapRemaining: number;
  /** A point waiting for its B. */
  pendingA: number | null;
  capabilities: SourceCapabilities;
  size: { width: number; height: number } | null;
  /** True while the user intends playback (playing, buffering, or waiting in a gap). */
  wantsPlay: boolean;
}

export interface ControllerEvents {
  change: PlayerSnapshot;
  /** A pass just completed. */
  pass: { done: number; region: LoopRegion };
  /** The requested number of passes has been played. */
  finished: { region: LoopRegion; passes: number };
  /** The playhead jumped (seek or loop wrap): schedulers must resync. */
  jump: { timeSec: number; reason: 'seek' | 'wrap' };
  /** Fires on each count-in beat: index from 0, total beats. */
  countInBeat: { index: number; total: number };
}

export interface CountInSpec {
  beats: number;
  /** Wall-clock seconds per beat (already divided by the playback rate). */
  beatSec: number;
}

/** Plays count-in clicks. Returns the wall-clock (performance.now) time at which playback must start. */
export type CountInPlayer = (spec: CountInSpec, onBeat: (index: number) => void, signal: AbortSignal) => Promise<void>;

export interface Scheduler {
  now(): number;
  raf(cb: () => void): number;
  cancelRaf(handle: number): void;
  setTimeout(cb: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

const browserScheduler: Scheduler = {
  now: () => performance.now(),
  raf: (cb) => requestAnimationFrame(cb),
  cancelRaf: (handle) => cancelAnimationFrame(handle),
  setTimeout: (cb, ms) => window.setTimeout(cb, ms),
  clearTimeout: (handle) => window.clearTimeout(handle),
};

type FrameListener = (timeSec: number, wallDeltaSec: number, playing: boolean) => void;

export class PlaybackController {
  readonly source: VideoSource;
  private readonly scheduler: Scheduler;
  private readonly events = new Emitter<ControllerEvents>();
  private readonly frameListeners = new Set<FrameListener>();
  private snapshot: PlayerSnapshot;
  private offs: Array<() => void> = [];
  private rafHandle: number | null = null;
  private fallbackTimer: number | null = null;
  private lastTickAt = 0;
  private lastTickTime = 0;
  private tickSec = 1 / 60;
  private wasInside = false;
  private gapAbort: AbortController | null = null;
  private gapTimer: number | null = null;
  private destroyed = false;
  private countInSpec: (() => CountInSpec | null) | null = null;
  private countInPlayer: CountInPlayer | null = null;
  private countInOnPlay = false;

  constructor(source: VideoSource, scheduler: Scheduler = browserScheduler) {
    this.source = source;
    this.scheduler = scheduler;
    this.snapshot = {
      status: source.getStatus(),
      error: source.getError(),
      durationSec: source.getDuration(),
      rate: source.getRate(),
      volume: source.getVolume(),
      muted: source.isMuted(),
      loop: { ...DEFAULT_LOOP },
      passesDone: 0,
      gap: 'none',
      gapRemaining: 0,
      pendingA: null,
      capabilities: source.getCapabilities(),
      size: source.getNaturalSize(),
      wantsPlay: false,
    };
    this.offs.push(
      source.on('status', (status) => this.onStatus(status)),
      source.on('error', (error) => this.patch({ error })),
      source.on('duration', (durationSec) => this.patch({ durationSec })),
      source.on('rate', (rate) => this.patch({ rate })),
      source.on('volume', ({ volume, muted }) => this.patch({ volume, muted })),
      source.on('resize', (size) => this.patch({ size })),
      source.on('capabilities', (capabilities) => this.patch({ capabilities })),
      source.on('seeked', () => this.notifyFrame(0)),
    );
  }

  /* ---------------------------------------------------------------- */
  /* Subscription                                                      */
  /* ---------------------------------------------------------------- */

  getSnapshot = (): PlayerSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => this.events.on('change', listener);

  on<K extends keyof ControllerEvents>(event: K, handler: (payload: ControllerEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }

  /** Called every display frame with the media time. Use for imperative UI (playhead, count display). */
  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  getTime(): number {
    return this.source.getCurrentTime();
  }

  private patch(partial: Partial<PlayerSnapshot>): void {
    if (this.destroyed) return;
    let changed = false;
    for (const key of Object.keys(partial) as Array<keyof PlayerSnapshot>) {
      if (this.snapshot[key] !== partial[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.snapshot = { ...this.snapshot, ...partial };
    this.events.emit('change', this.snapshot);
  }

  private notifyFrame(wallDeltaSec: number): void {
    const t = this.source.getCurrentTime();
    const playing = this.snapshot.status === 'playing';
    for (const listener of Array.from(this.frameListeners)) listener(t, wallDeltaSec, playing);
  }

  /* ---------------------------------------------------------------- */
  /* Tick loop                                                         */
  /* ---------------------------------------------------------------- */

  private onStatus(status: PlaybackStatus): void {
    const patch: Partial<PlayerSnapshot> = {
      status,
      error: status === 'error' ? (this.source.getError() ?? this.snapshot.error) : this.snapshot.error,
    };
    if (status === 'ready' || status === 'playing') {
      patch.durationSec = this.source.getDuration() || this.snapshot.durationSec;
      patch.capabilities = this.source.getCapabilities();
      patch.size = this.source.getNaturalSize() ?? this.snapshot.size;
      if (status === 'playing') patch.error = null;
    }
    if (status === 'paused' && this.snapshot.gap === 'none') patch.wantsPlay = false;
    if (status === 'playing') patch.wantsPlay = true;
    if (status === 'error') patch.wantsPlay = false;
    this.patch(patch);

    if (status === 'playing' || status === 'buffering') {
      this.startTicking();
    } else if (status === 'ended') {
      this.onEnded();
    } else if (this.snapshot.gap === 'none') {
      this.stopTicking();
      this.notifyFrame(0);
    }
  }

  private startTicking(): void {
    if (this.rafHandle !== null || this.destroyed) return;
    this.lastTickAt = this.scheduler.now();
    this.lastTickTime = this.source.getCurrentTime();
    const region = this.snapshot.loop.region;
    this.wasInside = region ? isInside(this.lastTickTime, region, 0.05) : false;
    const loop = () => {
      this.rafHandle = this.scheduler.raf(loop);
      this.tick();
    };
    this.rafHandle = this.scheduler.raf(loop);
    // rAF stops in background tabs; a slow timer keeps loop boundaries honoured (coarsely) there.
    const fallback = () => {
      this.fallbackTimer = this.scheduler.setTimeout(fallback, 250);
      if (this.scheduler.now() - this.lastTickAt > 200) this.tick();
    };
    this.fallbackTimer = this.scheduler.setTimeout(fallback, 250);
  }

  private stopTicking(): void {
    if (this.rafHandle !== null) this.scheduler.cancelRaf(this.rafHandle);
    if (this.fallbackTimer !== null) this.scheduler.clearTimeout(this.fallbackTimer);
    this.rafHandle = null;
    this.fallbackTimer = null;
  }

  private tick(): void {
    if (this.destroyed) return;
    const nowMs = this.scheduler.now();
    const wallDelta = Math.max(0, (nowMs - this.lastTickAt) / 1000);
    this.lastTickAt = nowMs;
    // Smoothed polling interval; background ticks (250 ms+) are not allowed to inflate the look-ahead.
    if (wallDelta > 0 && wallDelta < 0.1) this.tickSec = this.tickSec * 0.9 + wallDelta * 0.1;

    const t = this.source.getCurrentTime();
    const { loop } = this.snapshot;
    if (loop.enabled && loop.region && this.snapshot.status === 'playing' && this.snapshot.gap === 'none') {
      const region = loop.region;
      if (shouldWrap({ timeSec: t, wasInside: this.wasInside, region, rate: this.snapshot.rate, tickSec: this.tickSec })) {
        this.completePass(region);
        this.notifyFrame(wallDelta);
        return;
      }
      this.wasInside = isInside(t, region);
    }
    this.lastTickTime = t;
    this.notifyFrame(wallDelta);
  }

  private onEnded(): void {
    const { loop } = this.snapshot;
    // A loop that runs to the very end of the media finishes via `ended`, not via the tick.
    if (loop.enabled && loop.region && this.wasInside && loop.region.endSec >= this.snapshot.durationSec - 0.25) {
      this.patch({ wantsPlay: true });
      this.completePass(loop.region);
      return;
    }
    this.stopTicking();
    this.patch({ wantsPlay: false });
    this.notifyFrame(0);
  }

  private completePass(region: LoopRegion): void {
    const done = this.snapshot.passesDone + 1;
    this.patch({ passesDone: done });
    this.events.emit('pass', { done, region });
    if (this.destroyed) return;
    // A 'pass' listener (a practice plan) may have stopped playback, turned the loop off,
    // or moved it on to the next step. Each of those decides what happens next.
    if (!this.snapshot.wantsPlay) {
      this.wasInside = false;
      return;
    }
    const { loop } = this.snapshot;
    if (!loop.enabled || !loop.region) {
      this.wasInside = false;
      return;
    }
    const next = loop.region;
    const moved = next.startSec !== region.startSec || next.endSec !== region.endSec;

    if (!moved && afterPass(loop.repeat, done) === 'finished') {
      this.source.pause();
      this.source.seek(region.endSec, { precise: true });
      this.wasInside = false;
      this.patch({ wantsPlay: false });
      this.events.emit('finished', { region, passes: done });
      return;
    }

    const needsGap = loop.restSec > 0 || (loop.countIn && this.currentCountIn() !== null);
    if (!needsGap) {
      // Seamless: jump back without pausing so the audio gap is as short as the browser allows.
      // A source that ran into the end of the media has paused itself and must be restarted.
      const stopped = this.source.getStatus() !== 'playing' && this.source.getStatus() !== 'buffering';
      this.source.seek(next.startSec, { precise: true });
      this.wasInside = true;
      this.events.emit('jump', { timeSec: next.startSec, reason: 'wrap' });
      if (stopped) void this.source.play();
      return;
    }

    this.source.pause();
    this.source.seek(next.startSec, { precise: true });
    this.events.emit('jump', { timeSec: next.startSec, reason: 'wrap' });
    void this.runGap(loop.restSec, loop.countIn);
  }

  /* ---------------------------------------------------------------- */
  /* Gaps: rest + count-in                                             */
  /* ---------------------------------------------------------------- */

  setCountIn(spec: (() => CountInSpec | null) | null, player: CountInPlayer | null, onPlay: boolean): void {
    this.countInSpec = spec;
    this.countInPlayer = player;
    this.countInOnPlay = onPlay;
  }

  private currentCountIn(): CountInSpec | null {
    if (!this.countInSpec || !this.countInPlayer) return null;
    const spec = this.countInSpec();
    if (!spec || spec.beats <= 0 || !(spec.beatSec > 0)) return null;
    return spec;
  }

  private cancelGap(): void {
    this.gapAbort?.abort();
    this.gapAbort = null;
    if (this.gapTimer !== null) this.scheduler.clearTimeout(this.gapTimer);
    this.gapTimer = null;
    if (this.snapshot.gap !== 'none') this.patch({ gap: 'none', gapRemaining: 0 });
  }

  private async runGap(restSec: number, withCountIn: boolean): Promise<void> {
    this.cancelGap();
    const abort = new AbortController();
    this.gapAbort = abort;
    this.patch({ wantsPlay: true });
    this.startTicking();

    if (restSec > 0) {
      const endsAt = this.scheduler.now() + restSec * 1000;
      this.patch({ gap: 'rest', gapRemaining: Math.ceil(restSec) });
      await new Promise<void>((resolve) => {
        const step = () => {
          if (abort.signal.aborted) {
            resolve();
            return;
          }
          const left = (endsAt - this.scheduler.now()) / 1000;
          if (left <= 0) {
            resolve();
            return;
          }
          this.patch({ gapRemaining: Math.ceil(left) });
          this.gapTimer = this.scheduler.setTimeout(step, Math.min(250, left * 1000));
        };
        step();
      });
      if (abort.signal.aborted) return;
    }

    const spec = withCountIn ? this.currentCountIn() : null;
    if (spec && this.countInPlayer) {
      this.patch({ gap: 'count-in', gapRemaining: spec.beats });
      try {
        await this.countInPlayer(
          spec,
          (index) => {
            if (abort.signal.aborted) return;
            this.patch({ gapRemaining: spec.beats - index });
            this.events.emit('countInBeat', { index, total: spec.beats });
          },
          abort.signal,
        );
      } catch {
        /* cancelled or audio unavailable: fall through and simply start */
      }
      if (abort.signal.aborted) return;
    }

    this.gapAbort = null;
    this.patch({ gap: 'none', gapRemaining: 0 });
    const region = this.snapshot.loop.region;
    this.wasInside = region ? isInside(this.source.getCurrentTime(), region, 0.05) : false;
    await this.source.play();
  }

  /* ---------------------------------------------------------------- */
  /* Transport                                                         */
  /* ---------------------------------------------------------------- */

  async play(options: { countIn?: boolean } = {}): Promise<void> {
    if (this.destroyed || this.snapshot.status === 'error') return;
    if (this.snapshot.gap !== 'none') return;
    const { loop } = this.snapshot;
    if (loop.enabled && loop.region) {
      const t = this.source.getCurrentTime();
      // Starting outside the loop (or parked on B after a finished run) restarts it from A.
      if (!isInside(t, loop.region, 0.02) || t >= loop.region.endSec - 0.05) {
        this.source.seek(loop.region.startSec, { precise: true });
        this.events.emit('jump', { timeSec: loop.region.startSec, reason: 'seek' });
        if (afterPass(loop.repeat, this.snapshot.passesDone) === 'finished') this.patch({ passesDone: 0 });
      }
    }
    const wantCountIn = options.countIn ?? this.countInOnPlay;
    if (wantCountIn && this.currentCountIn()) {
      await this.runGap(0, true);
      return;
    }
    this.patch({ wantsPlay: true });
    await this.source.play();
  }

  pause(): void {
    this.cancelGap();
    this.patch({ wantsPlay: false });
    this.source.pause();
    if (this.snapshot.status !== 'playing' && this.snapshot.status !== 'buffering') this.stopTicking();
  }

  toggle(): void {
    if (this.snapshot.wantsPlay || this.snapshot.status === 'playing' || this.snapshot.status === 'buffering') this.pause();
    else void this.play();
  }

  seek(timeSec: number, options: { precise?: boolean } = {}): void {
    const max = this.snapshot.durationSec > 0 ? this.snapshot.durationSec : Number.MAX_SAFE_INTEGER;
    const target = clamp(timeSec, 0, max);
    this.cancelGapKeepIntent();
    this.source.seek(target, { precise: options.precise ?? true });
    const region = this.snapshot.loop.region;
    this.wasInside = region ? isInside(target, region) : false;
    this.lastTickTime = target;
    this.events.emit('jump', { timeSec: target, reason: 'seek' });
    this.notifyFrame(0);
  }

  /** A seek during a rest/count-in cancels the gap; playback resumes if it was intended. */
  private cancelGapKeepIntent(): void {
    if (this.snapshot.gap === 'none') return;
    const wanted = this.snapshot.wantsPlay;
    this.cancelGap();
    if (wanted) void this.source.play();
  }

  seekBy(deltaSec: number): void {
    this.seek(this.source.getCurrentTime() + deltaSec);
  }

  /** Steps whole frames while paused. Precision is reported by `source.getFrameStep()`. */
  stepFrames(frames: number): void {
    const info = this.source.getFrameStep();
    if (info.mode === 'none' || !info.frameDurationSec) return;
    if (this.snapshot.status === 'playing') this.pause();
    const frame = info.frameDurationSec;
    const current = this.source.getCurrentTime();
    // Aim for the middle of the target frame so rounding never lands on the previous one.
    const index = Math.round(current / frame) + frames;
    this.seek(Math.max(0, index * frame + frame * 0.01), { precise: true });
  }

  setRate(rate: number): number {
    const applied = this.source.setRate(rate);
    this.patch({ rate: applied });
    this.events.emit('jump', { timeSec: this.source.getCurrentTime(), reason: 'seek' });
    return applied;
  }

  nudgeRate(direction: 1 | -1): number {
    // Ask the source, not the snapshot: a YouTube player only reports its real rate list after it starts.
    return this.setRate(stepRate(this.snapshot.rate, direction, this.source.getCapabilities()));
  }

  setPreservePitch(preserve: boolean): void {
    this.source.setPreservePitch(preserve);
  }

  setVolume(volume: number): void {
    this.source.setVolume(clamp(volume, 0, 1));
    this.patch({ volume: this.source.getVolume() });
  }

  setMuted(muted: boolean): void {
    this.source.setMuted(muted);
    this.patch({ muted });
  }

  /* ---------------------------------------------------------------- */
  /* Loop                                                              */
  /* ---------------------------------------------------------------- */

  private setLoopSettings(next: LoopSettings, resetPasses: boolean): void {
    const t = this.source.getCurrentTime();
    this.wasInside = next.enabled && next.region ? isInside(t, next.region) : false;
    this.patch({ loop: next, ...(resetPasses ? { passesDone: 0 } : {}) });
  }

  /** Sets A–B and turns the loop on. Returns the region actually applied (null when invalid). */
  setLoop(startSec: number, endSec: number, options: { enable?: boolean } = {}): LoopRegion | null {
    const region = normalizeRegion(startSec, endSec, this.snapshot.durationSec);
    if (!region) return null;
    this.cancelGap();
    this.setLoopSettings({ ...this.snapshot.loop, region, enabled: options.enable ?? true }, true);
    this.patch({ pendingA: null });
    return region;
  }

  clearLoop(): void {
    this.cancelGap();
    this.setLoopSettings({ ...this.snapshot.loop, region: null, enabled: false }, true);
    this.patch({ pendingA: null });
  }

  setLoopEnabled(enabled: boolean): void {
    if (!this.snapshot.loop.region) return;
    this.setLoopSettings({ ...this.snapshot.loop, enabled }, true);
  }

  setRepeat(repeat: Repeat): void {
    const value = repeat === 'infinite' ? repeat : Math.max(1, Math.round(repeat));
    this.setLoopSettings({ ...this.snapshot.loop, repeat: value }, true);
  }

  setRest(restSec: number): void {
    this.setLoopSettings({ ...this.snapshot.loop, restSec: clamp(restSec, 0, 120) }, false);
  }

  setLoopCountIn(countIn: boolean): void {
    this.setLoopSettings({ ...this.snapshot.loop, countIn }, false);
  }

  resetPasses(): void {
    this.patch({ passesDone: 0 });
  }

  /** First press marks A, second press marks B and starts looping. */
  markA(): void {
    this.patch({ pendingA: this.source.getCurrentTime() });
  }

  markB(): LoopRegion | null {
    const a = this.snapshot.pendingA ?? this.snapshot.loop.region?.startSec;
    if (a === undefined || a === null) return null;
    const b = this.source.getCurrentTime();
    if (b <= a) return null;
    return this.setLoop(a, b);
  }

  destroy(): void {
    this.cancelGap();
    this.stopTicking();
    this.destroyed = true;
    for (const off of this.offs) off();
    this.offs = [];
    this.frameListeners.clear();
    this.events.clear();
    this.source.destroy();
  }
}

export type { LoopRegion, LoopSettings, Repeat };
