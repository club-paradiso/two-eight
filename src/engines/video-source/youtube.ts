/// <reference types="youtube" />
import { Emitter } from '@/lib/util';
import {
  nearestRate,
  type FrameStepInfo,
  type PlaybackStatus,
  type SourceCapabilities,
  type SourceError,
  type SourceEvents,
  type VideoSource,
} from './types';

/**
 * YouTube playback through the official IFrame Player API only.
 *
 * What this adapter deliberately does not do:
 *  - download or extract the stream, or read its pixels/audio (the embed is cross-origin);
 *  - hide, cover or transform the player (YouTube's own controls and branding stay visible);
 *  - block ads.
 * Consequently frame access, audio analysis and visual transforms report `false`.
 */

const API_SRC = 'https://www.youtube.com/iframe_api';
/** Privacy-enhanced host: no cookies until the user plays. */
const PLAYER_HOST = 'https://www.youtube-nocookie.com';
const YOUTUBE_DEFAULT_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

type YTNamespace = typeof YT;

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTNamespace> | null = null;

/** Loads the IFrame API once. Rejects (and can be retried) when the script cannot be fetched. */
export function loadYouTubeApi(timeoutMs = 15_000): Promise<YTNamespace> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const fail = (reason: string) => {
      apiPromise = null;
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail('timeout'), timeoutMs);
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      previous?.();
      if (window.YT?.Player) resolve(window.YT);
      else fail('api-missing');
    };
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${API_SRC}"]`);
    if (existing) existing.remove();
    const script = document.createElement('script');
    script.src = API_SRC;
    script.async = true;
    script.onerror = () => {
      clearTimeout(timer);
      script.remove();
      fail('network');
    };
    document.head.appendChild(script);
  });
  return apiPromise;
}

/** https://developers.google.com/youtube/iframe_api_reference#onError */
export function mapYouTubeError(code: number): SourceError {
  switch (code) {
    case 2:
      return { code: 'unavailable', detail: 'YouTube error 2: invalid video id.' };
    case 5:
      return { code: 'unsupported', detail: 'YouTube error 5: HTML5 player error.' };
    case 100:
      return { code: 'unavailable', detail: 'YouTube error 100: removed or private.' };
    case 101:
    case 150:
    case 153:
      return { code: 'embed-blocked', detail: `YouTube error ${code}: embedding not allowed by the owner.` };
    default:
      return { code: 'unknown', detail: `YouTube error ${code}.` };
  }
}

export interface YouTubeSourceOptions {
  videoId: string;
  startSec?: number;
  /** UI language for the player chrome. */
  language?: string;
}

export class YouTubeSource implements VideoSource {
  readonly kind = 'youtube' as const;
  private readonly options: YouTubeSourceOptions;
  private readonly events = new Emitter<SourceEvents>();
  private player: YT.Player | null = null;
  private status: PlaybackStatus = 'idle';
  private error: SourceError | null = null;
  private duration = 0;
  private rates: number[] = [...YOUTUBE_DEFAULT_RATES];
  private rate = 1;
  private destroyed = false;
  /** The API reports time in coarse steps; we interpolate between reports for smooth counts. */
  private lastReportedTime = 0;
  private lastReportAt = 0;
  private pendingSeek: number | null = null;

  constructor(options: YouTubeSourceOptions) {
    this.options = options;
  }

  getCapabilities(): SourceCapabilities {
    return {
      frameAccess: false,
      audioAnalysis: false,
      visualTransform: false,
      rates: [...this.rates],
      continuousRate: false,
      preservesPitch: true,
      volumeControl: true,
      offline: false,
      exportable: false,
      seekPrecision: 'keyframe-approx',
    };
  }

  async mount(container: HTMLElement): Promise<void> {
    this.setStatus('loading');
    let api: YTNamespace;
    try {
      api = await loadYouTubeApi();
    } catch (cause) {
      const error: SourceError = {
        code: 'network',
        detail: `Could not load the YouTube player (${cause instanceof Error ? cause.message : 'unknown'}).`,
      };
      this.fail(error);
      throw error;
    }
    if (this.destroyed) return;

    const host = document.createElement('div');
    host.style.cssText = 'width:100%;height:100%;';
    container.replaceChildren(host);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const error: SourceError = { code: 'network', detail: 'The YouTube player did not become ready.' };
        this.fail(error);
        reject(error);
      }, 20_000);

      this.player = new api.Player(host, {
        host: PLAYER_HOST,
        videoId: this.options.videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          playsinline: 1,
          rel: 0,
          controls: 1,
          enablejsapi: 1,
          origin: window.location.origin,
          hl: this.options.language,
          start: this.options.startSec ? Math.floor(this.options.startSec) : undefined,
        },
        events: {
          onReady: () => {
            if (this.destroyed) return;
            clearTimeout(timer);
            this.refreshMeta();
            this.setStatus('ready');
            if (!settled) {
              settled = true;
              resolve();
            }
          },
          onStateChange: (event) => this.onState(event.data),
          onPlaybackRateChange: (event) => {
            this.syncClock();
            this.rate = event.data;
            this.events.emit('rate', event.data);
          },
          onError: (event) => {
            clearTimeout(timer);
            const error = mapYouTubeError(event.data);
            this.fail(error);
            if (!settled) {
              settled = true;
              reject(error);
            }
          },
        },
      });
      const iframe = this.player.getIframe?.();
      if (iframe) {
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        iframe.setAttribute('title', 'YouTube video player');
      }
    });
  }

  private refreshMeta(): void {
    const player = this.player;
    if (!player) return;
    try {
      const duration = player.getDuration();
      if (duration > 0 && duration !== this.duration) {
        this.duration = duration;
        this.events.emit('duration', duration);
      }
      const available = player.getAvailablePlaybackRates();
      if (Array.isArray(available) && available.length > 0) {
        const sorted = [...available].sort((a, b) => a - b);
        if (sorted.join() !== this.rates.join()) {
          this.rates = sorted;
          this.events.emit('capabilities', this.getCapabilities());
        }
      }
      this.rate = player.getPlaybackRate();
    } catch {
      /* player not fully initialised yet */
    }
  }

  private onState(state: number): void {
    this.syncClock();
    // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    switch (state) {
      case 1:
        this.refreshMeta();
        this.setStatus('playing');
        break;
      case 2:
        this.setStatus('paused');
        break;
      case 3:
        this.setStatus('buffering');
        break;
      case 0:
        this.setStatus('ended');
        break;
      case 5:
      case -1:
        if (this.status === 'loading') this.setStatus('ready');
        break;
      default:
        break;
    }
  }

  /** Re-reads the player clock. Called on every state change and whenever the value moves. */
  private syncClock(): void {
    const player = this.player;
    if (!player) return;
    try {
      const t = player.getCurrentTime();
      if (typeof t === 'number' && Number.isFinite(t)) {
        this.lastReportedTime = t;
        this.lastReportAt = performance.now();
      }
    } catch {
      /* not ready */
    }
  }

  private setStatus(next: PlaybackStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.events.emit('status', next);
  }

  private fail(error: SourceError): void {
    this.error = error;
    this.setStatus('error');
    this.events.emit('error', error);
  }

  destroy(): void {
    this.destroyed = true;
    try {
      this.player?.destroy();
    } catch {
      /* iframe already removed */
    }
    this.player = null;
    this.events.clear();
  }

  async play(): Promise<void> {
    try {
      this.player?.playVideo();
    } catch {
      /* not ready */
    }
  }

  pause(): void {
    try {
      this.player?.pauseVideo();
    } catch {
      /* not ready */
    }
  }

  seek(timeSec: number): void {
    const player = this.player;
    if (!player) return;
    const target = Math.max(0, this.duration > 0 ? Math.min(timeSec, this.duration) : timeSec);
    try {
      player.seekTo(target, true);
    } catch {
      return;
    }
    this.pendingSeek = target;
    this.lastReportedTime = target;
    this.lastReportAt = performance.now();
    if (this.status === 'ended') this.setStatus('paused');
    this.events.emit('seeked', target);
  }

  getCurrentTime(): number {
    const player = this.player;
    if (!player) return 0;
    let reported = this.lastReportedTime;
    try {
      const t = player.getCurrentTime();
      if (typeof t === 'number' && Number.isFinite(t)) reported = t;
    } catch {
      /* not ready */
    }
    const nowMs = performance.now();
    if (this.pendingSeek !== null) {
      // Until the player catches up with a seek it keeps reporting the old position.
      if (Math.abs(reported - this.pendingSeek) < 1.5 || nowMs - this.lastReportAt > 2500) this.pendingSeek = null;
      else return this.pendingSeek;
    }
    if (reported !== this.lastReportedTime) {
      this.lastReportedTime = reported;
      this.lastReportAt = nowMs;
      return reported;
    }
    if (this.status !== 'playing') return reported;
    // Same value as last time: the API has not ticked yet. Extrapolate, capped at 0.5 s.
    const elapsed = Math.min(0.5, (nowMs - this.lastReportAt) / 1000);
    const estimate = reported + elapsed * this.rate;
    return this.duration > 0 ? Math.min(estimate, this.duration) : estimate;
  }

  getDuration(): number {
    if (this.duration === 0) this.refreshMeta();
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
    const applied = nearestRate(rate, this.getCapabilities());
    try {
      this.syncClock();
      this.player?.setPlaybackRate(applied);
      this.rate = applied;
    } catch {
      /* not ready */
    }
    return applied;
  }

  setPreservePitch(): void {
    /* YouTube always preserves pitch; nothing to configure. */
  }

  getVolume(): number {
    try {
      return (this.player?.getVolume() ?? 100) / 100;
    } catch {
      return 1;
    }
  }

  setVolume(volume: number): void {
    try {
      this.player?.setVolume(Math.round(Math.min(1, Math.max(0, volume)) * 100));
      this.events.emit('volume', { volume, muted: this.isMuted() });
    } catch {
      /* not ready */
    }
  }

  isMuted(): boolean {
    try {
      return this.player?.isMuted() ?? false;
    } catch {
      return false;
    }
  }

  setMuted(muted: boolean): void {
    try {
      if (muted) this.player?.mute();
      else this.player?.unMute();
      this.events.emit('volume', { volume: this.getVolume(), muted });
    } catch {
      /* not ready */
    }
  }

  getFrameStep(): FrameStepInfo {
    return { mode: 'none', frameDurationSec: null };
  }

  getNaturalSize(): { width: number; height: number } | null {
    return null;
  }

  getVideoElement(): HTMLVideoElement | null {
    return null;
  }

  on<K extends keyof SourceEvents>(event: K, handler: (payload: SourceEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }
}
