import { beatAtTime, countLabelOfBeat, timeAtBeat, type GridLike } from '@/engines/counts/grid';
import type { CountInPlayer, CountInSpec } from './controller';

/**
 * Click generator on the Web Audio clock.
 *
 * Two jobs:
 *  1. Count-in: N clicks at a fixed interval while the video is paused.
 *  2. In-playback metronome: clicks on the beat grid, scheduled a short way ahead
 *     and re-anchored to the video's media clock every frame so they cannot drift.
 *
 * Synthesised oscillator clicks — no audio assets to license or download.
 */

type AudioContextCtor = typeof AudioContext;

function contextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export function isMetronomeSupported(): boolean {
  return contextCtor() !== null;
}

export class Metronome {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private volume = 0.6;
  /** Highest beat index already scheduled for in-playback clicks. */
  private scheduledThrough = Number.NEGATIVE_INFINITY;
  private pending: Array<{ stopAt: number; nodes: AudioScheduledSourceNode }> = [];

  /**
   * Must be called from a user gesture at least once (autoplay policy).
   * Returns false when audio is unavailable; callers then fall back to visual counting.
   */
  async unlock(): Promise<boolean> {
    const Ctor = contextCtor();
    if (!Ctor) return false;
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new Ctor({ latencyHint: 'interactive' });
        this.master = this.ctx.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return this.ctx.state === 'running';
    } catch {
      return false;
    }
  }

  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.01);
  }

  isRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  /** How long after `ctx.currentTime` a scheduled sample is actually heard. */
  private outputLatency(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const out = (ctx as AudioContext & { outputLatency?: number }).outputLatency;
    return (typeof out === 'number' && Number.isFinite(out) ? out : 0) + (ctx.baseLatency || 0);
  }

  private click(atCtxTime: number, accent: 'one' | 'five' | 'beat'): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const when = Math.max(ctx.currentTime, atCtxTime);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = accent === 'one' ? 1760 : accent === 'five' ? 1320 : 880;
    const peak = accent === 'beat' ? 0.5 : 0.9;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(peak, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    osc.connect(gain).connect(master);
    osc.start(when);
    osc.stop(when + 0.06);
    this.pending.push({ stopAt: when + 0.06, nodes: osc });
    if (this.pending.length > 64) this.pending = this.pending.filter((p) => p.stopAt > ctx.currentTime);
  }

  /** Cancels clicks that have been scheduled but not yet played (after a seek, pause or rate change). */
  flush(): void {
    const ctx = this.ctx;
    if (ctx) {
      for (const item of this.pending) {
        if (item.stopAt > ctx.currentTime) {
          try {
            item.nodes.stop();
          } catch {
            /* already stopped */
          }
        }
      }
    }
    this.pending = [];
    this.scheduledThrough = Number.NEGATIVE_INFINITY;
  }

  /**
   * In-playback scheduling. Call every frame while playing.
   * Any beat whose media time falls within the next `lookaheadSec` of wall time gets a click,
   * placed on the audio clock at the moment the video will reach it.
   */
  scheduleForPlayback(grid: GridLike, mediaTimeSec: number, rate: number, lookaheadSec = 0.15): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !(rate > 0)) return;
    const horizon = mediaTimeSec + lookaheadSec * rate;
    const position = beatAtTime(grid, mediaTimeSec);
    const first = Math.max(Math.ceil(position - 1e-6), this.scheduledThrough + 1);
    const last = Math.floor(beatAtTime(grid, horizon));
    // After a seek far away, forget what we scheduled for the old position.
    if (first - position > 4 || this.scheduledThrough - position > 4) this.scheduledThrough = Math.ceil(position - 1e-6) - 1;
    const latency = this.outputLatency();
    for (let beat = Math.max(first, Math.ceil(position - 1e-6)); beat <= last; beat += 1) {
      const wallDelay = (timeAtBeat(grid, beat) - mediaTimeSec) / rate;
      const count = countLabelOfBeat(grid, beat);
      this.click(ctx.currentTime + wallDelay - latency, count === 1 ? 'one' : count === 5 ? 'five' : 'beat');
      this.scheduledThrough = beat;
    }
  }

  /**
   * Count-in: `beats` clicks, `beatSec` apart. Resolves exactly one beat after the last
   * click — the moment the first count of the loop should sound.
   */
  countIn: CountInPlayer = (spec: CountInSpec, onBeat, signal) => {
    return new Promise<void>((resolve, reject) => {
      const ctx = this.ctx;
      const timers: number[] = [];
      const cleanup = () => {
        for (const timer of timers) window.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        this.flush();
        reject(new DOMException('Count-in cancelled', 'AbortError'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort);
      const audible = ctx !== null && ctx.state === 'running';
      const start = audible ? ctx.currentTime + 0.06 : 0;
      for (let i = 0; i < spec.beats; i += 1) {
        // "5, 6, 7, 8": the last four beats before the downbeat; accent the first of the bar.
        if (audible) this.click(start + i * spec.beatSec, i === 0 ? 'five' : 'beat');
        timers.push(window.setTimeout(() => onBeat(i), (0.06 + i * spec.beatSec) * 1000));
      }
      timers.push(
        window.setTimeout(
          () => {
            cleanup();
            resolve();
          },
          (0.06 + spec.beats * spec.beatSec) * 1000,
        ),
      );
    });
  };

  async close(): Promise<void> {
    this.flush();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ */
/* Spoken counts                                                       */
/* ------------------------------------------------------------------ */

const SPOKEN: Record<'ko' | 'en', string[]> = {
  en: ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'],
  ko: ['하나', '둘', '셋', '넷', '다섯', '여섯', '일곱', '여덟'],
};

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

/**
 * Speaks a count with the device's own voice. This is on-device synthesis on every
 * major browser, but its start latency varies (tens to hundreds of ms), so it is
 * offered as an aid for the count-in, not as a timing reference.
 */
export function speakCount(count: number, language: 'ko' | 'en', beatSec: number): void {
  if (!isSpeechSynthesisSupported()) return;
  const word = SPOKEN[language][(count - 1) % 8];
  if (!word) return;
  try {
    const utterance = new SpeechSynthesisUtterance(word);
    utterance.lang = language === 'ko' ? 'ko-KR' : 'en-US';
    // Speak faster at fast tempos so words do not pile up.
    utterance.rate = Math.min(2.4, Math.max(1, 0.55 / Math.max(0.2, beatSec)));
    utterance.volume = 1;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  } catch {
    /* speech is optional */
  }
}
