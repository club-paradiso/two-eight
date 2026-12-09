import type { SourceKind } from '@/lib/types';
import { Emitter, clamp, deferred } from '@/lib/util';
import {
  MAX_RATE,
  MIN_RATE,
  STANDARD_RATES,
  nearestRate,
  type FrameStepInfo,
  type PlaybackStatus,
  type SourceCapabilities,
  type SourceError,
  type SourceEvents,
  type VideoSource,
} from './types';

type PitchVideo = HTMLVideoElement & {
  preservesPitch?: boolean;
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
};

type RvfcVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; presentedFrames: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export interface HtmlVideoSourceOptions {
  kind: Extract<SourceKind, 'local' | 'recording' | 'cloud'>;
  /** Local bytes. An object URL is created and revoked by the source. */
  blob?: Blob;
  /** Remote URL (signed cloud URL). Mutually exclusive with `blob`. */
  url?: string;
  /** Recordings made by MediaRecorder often have no duration in the container. */
  knownDurationSec?: number;
  /** Cloud sources cannot be analysed unless the server sends CORS headers; assume not. */
  crossOriginReadable?: boolean;
  muted?: boolean;
}

/** Maps a media element failure to a product-level error. */
export function mapMediaError(error: MediaError | null, networkState?: number): SourceError {
  if (!error) return { code: 'unknown' };
  const detail = `MediaError ${error.code}${error.message ? `: ${error.message}` : ''}`;
  switch (error.code) {
    case 2: // MEDIA_ERR_NETWORK
      return { code: 'network', detail };
    case 3: // MEDIA_ERR_DECODE
      return { code: 'decode', detail };
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
      // NETWORK_NO_SOURCE (3) with a blob URL means the bytes could not be opened at all.
      return { code: 'unsupported', detail: `${detail}${networkState === 3 ? ' (no supported source)' : ''}` };
    default:
      return { code: 'unknown', detail };
  }
}

/**
 * Local files, recordings and (signed-URL) cloud videos all play through a plain
 * HTMLVideoElement. It is the most compatible path on every target browser and
 * needs no re-encoding for sources the browser can already decode.
 */
export class HtmlVideoSource implements VideoSource {
  readonly kind: SourceKind;
  private readonly options: HtmlVideoSourceOptions;
  private readonly events = new Emitter<SourceEvents>();
  private video: PitchVideo | null = null;
  private objectUrl: string | null = null;
  private status: PlaybackStatus = 'idle';
  private error: SourceError | null = null;
  private duration = 0;
  private destroyed = false;
  private frameDuration: number | null = null;
  private rvfcHandle: number | null = null;
  private lastFrameMediaTime: number | null = null;
  private frameSamples: number[] = [];
  private detach: Array<() => void> = [];
  private wantPreservePitch = true;

  constructor(options: HtmlVideoSourceOptions) {
    this.kind = options.kind;
    this.options = options;
    this.duration = options.knownDurationSec ?? 0;
  }

  getCapabilities(): SourceCapabilities {
    const local = this.options.kind !== 'cloud';
    const readable = local || this.options.crossOriginReadable === true;
    return {
      frameAccess: readable,
      audioAnalysis: readable,
      visualTransform: true,
      rates: [...STANDARD_RATES],
      continuousRate: true,
      preservesPitch: this.pitchSupport(),
      volumeControl: true,
      offline: local,
      exportable: local,
      seekPrecision: 'frame',
    };
  }

  private pitchSupport(): boolean | null {
    const v = this.video;
    if (!v) return null;
    if ('preservesPitch' in v || 'mozPreservesPitch' in v || 'webkitPreservesPitch' in v) return true;
    return null;
  }

  async mount(container: HTMLElement): Promise<void> {
    if (this.destroyed) throw new Error('Source was destroyed');
    const video = document.createElement('video') as PitchVideo;
    this.video = video;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto';
    video.controls = false;
    video.muted = this.options.muted ?? false;
    video.disablePictureInPicture = false;
    (video as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;
    video.style.cssText = 'width:100%;height:100%;display:block;object-fit:contain;background:transparent;';
    if (this.options.kind === 'cloud' && this.options.crossOriginReadable) video.crossOrigin = 'anonymous';

    const ready = deferred<void>();
    let settled = false;

    const listen = <K extends keyof HTMLVideoElementEventMap>(type: K, handler: (event: HTMLVideoElementEventMap[K]) => void) => {
      video.addEventListener(type, handler);
      this.detach.push(() => video.removeEventListener(type, handler));
    };

    listen('loadedmetadata', () => {
      this.updateDuration();
      this.events.emit('resize', { width: video.videoWidth, height: video.videoHeight });
    });
    listen('durationchange', () => this.updateDuration());
    listen('loadeddata', () => {
      // A file whose video track cannot be decoded still fires loadeddata with a 0×0 picture.
      if (video.videoWidth === 0 || video.videoHeight === 0) {
        this.fail({ code: 'unsupported', detail: 'No decodable video track (0×0 picture).' });
        if (!settled) {
          settled = true;
          ready.reject(this.error);
        }
        return;
      }
      if (this.status === 'loading') this.setStatus('ready');
      if (!settled) {
        settled = true;
        ready.resolve();
      }
    });
    listen('resize', () => this.events.emit('resize', { width: video.videoWidth, height: video.videoHeight }));
    listen('playing', () => this.setStatus('playing'));
    listen('pause', () => {
      if (this.status !== 'ended' && this.status !== 'error') this.setStatus('paused');
    });
    listen('waiting', () => {
      if (!video.paused) this.setStatus('buffering');
    });
    listen('ended', () => this.setStatus('ended'));
    listen('seeked', () => this.events.emit('seeked', video.currentTime));
    listen('ratechange', () => this.events.emit('rate', video.playbackRate));
    listen('volumechange', () => this.events.emit('volume', { volume: video.volume, muted: video.muted }));
    listen('error', () => {
      const mapped = mapMediaError(video.error, video.networkState);
      this.fail(mapped);
      if (!settled) {
        settled = true;
        ready.reject(mapped);
      }
    });

    this.setStatus('loading');
    if (this.options.blob) {
      this.objectUrl = URL.createObjectURL(this.options.blob);
      video.src = this.objectUrl;
    } else if (this.options.url) {
      video.src = this.options.url;
    } else {
      const missing: SourceError = { code: 'missing' };
      this.fail(missing);
      throw missing;
    }
    container.replaceChildren(video);
    this.applyPitch();
    this.watchFrames();

    // Some browsers never fire loadeddata for a hidden/backgrounded element; don't hang forever.
    const timeout = setTimeout(() => {
      if (settled) return;
      if (video.readyState >= 1 && video.videoWidth > 0) {
        settled = true;
        if (this.status === 'loading') this.setStatus('ready');
        ready.resolve();
      } else if (video.readyState === 0) {
        settled = true;
        const stalled: SourceError = { code: 'unsupported', detail: 'Timed out waiting for metadata.' };
        this.fail(stalled);
        ready.reject(stalled);
      }
    }, 15_000);
    this.detach.push(() => clearTimeout(timeout));

    await ready.promise;
  }

  private updateDuration(): void {
    const video = this.video;
    if (!video) return;
    const d = video.duration;
    if (Number.isFinite(d) && d > 0) {
      if (d !== this.duration) {
        this.duration = d;
        this.events.emit('duration', d);
      }
    } else if (this.options.knownDurationSec && this.duration !== this.options.knownDurationSec) {
      // MediaRecorder WebM without a duration header: trust what we measured while recording.
      this.duration = this.options.knownDurationSec;
      this.events.emit('duration', this.duration);
    }
  }

  /** Measures the real frame duration from decoded frames, where the browser exposes them. */
  private watchFrames(): void {
    const video = this.video as RvfcVideo | null;
    if (!video || typeof video.requestVideoFrameCallback !== 'function') return;
    const onFrame = (_now: number, meta: { mediaTime: number }) => {
      if (this.destroyed || !this.video) return;
      if (this.lastFrameMediaTime !== null && !video.paused && Math.abs(video.playbackRate) > 0) {
        const delta = meta.mediaTime - this.lastFrameMediaTime;
        // Ignore seeks and dropped frames: only plausible single-frame steps (240 fps … 10 fps).
        if (delta > 1 / 250 && delta < 1 / 9) {
          this.frameSamples.push(delta);
          if (this.frameSamples.length > 40) this.frameSamples.shift();
          if (this.frameSamples.length >= 8) {
            const sorted = [...this.frameSamples].sort((a, b) => a - b);
            // Lower quartile: dropped frames only ever make deltas longer.
            this.frameDuration = sorted[Math.floor(sorted.length / 4)] ?? null;
          }
        }
      }
      this.lastFrameMediaTime = meta.mediaTime;
      this.rvfcHandle = video.requestVideoFrameCallback!(onFrame);
    };
    this.rvfcHandle = video.requestVideoFrameCallback(onFrame);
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
    for (const off of this.detach) off();
    this.detach = [];
    const video = this.video as RvfcVideo | null;
    if (video) {
      if (this.rvfcHandle !== null) video.cancelVideoFrameCallback?.(this.rvfcHandle);
      try {
        video.pause();
      } catch {
        /* element already gone */
      }
      // Releasing the src lets the browser free decoder memory immediately.
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* ignore */
      }
      video.remove();
    }
    this.video = null;
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.events.clear();
  }

  async play(): Promise<void> {
    const video = this.video;
    if (!video || this.status === 'error') return;
    if (this.status === 'ended' || (this.duration > 0 && video.currentTime >= this.duration - 0.01)) {
      video.currentTime = 0;
    }
    try {
      await video.play();
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'AbortError') return; // interrupted by a pause/seek: not a failure
      if (name === 'NotAllowedError') {
        this.events.emit('error', { code: 'autoplay-blocked', detail: 'Playback needs a tap first.' });
        return;
      }
      if (name === 'NotSupportedError') {
        this.fail({ code: 'unsupported', detail: String(error) });
        return;
      }
      throw error;
    }
  }

  pause(): void {
    this.video?.pause();
  }

  seek(timeSec: number, options: { precise?: boolean } = {}): void {
    const video = this.video;
    if (!video) return;
    const max = this.duration > 0 ? this.duration : Number.MAX_SAFE_INTEGER;
    const target = clamp(timeSec, 0, max);
    const fast = (video as HTMLVideoElement & { fastSeek?: (t: number) => void }).fastSeek;
    if (options.precise === false && typeof fast === 'function') {
      fast.call(video, target);
    } else {
      video.currentTime = target;
    }
    if (this.status === 'ended') this.setStatus('paused');
    this.lastFrameMediaTime = null;
  }

  getCurrentTime(): number {
    return this.video?.currentTime ?? 0;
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
    return this.video?.playbackRate ?? 1;
  }

  setRate(rate: number): number {
    const video = this.video;
    const applied = nearestRate(clamp(rate, MIN_RATE, MAX_RATE), this.getCapabilities());
    if (!video) return applied;
    try {
      video.playbackRate = applied;
      // defaultPlaybackRate keeps the rate across a `load()` or an `ended` → replay on Safari.
      video.defaultPlaybackRate = applied;
    } catch {
      return video.playbackRate;
    }
    this.applyPitch();
    return video.playbackRate;
  }

  setPreservePitch(preserve: boolean): void {
    this.wantPreservePitch = preserve;
    this.applyPitch();
  }

  private applyPitch(): void {
    const video = this.video;
    if (!video) return;
    if ('preservesPitch' in video) video.preservesPitch = this.wantPreservePitch;
    if ('mozPreservesPitch' in video) video.mozPreservesPitch = this.wantPreservePitch;
    if ('webkitPreservesPitch' in video) video.webkitPreservesPitch = this.wantPreservePitch;
  }

  getVolume(): number {
    return this.video?.volume ?? 1;
  }

  setVolume(volume: number): void {
    if (this.video) this.video.volume = clamp(volume, 0, 1);
  }

  isMuted(): boolean {
    return this.video?.muted ?? false;
  }

  setMuted(muted: boolean): void {
    if (this.video) this.video.muted = muted;
  }

  getFrameStep(): FrameStepInfo {
    if (this.frameDuration) return { mode: 'measured', frameDurationSec: this.frameDuration };
    return { mode: 'assumed', frameDurationSec: 1 / 30 };
  }

  getNaturalSize(): { width: number; height: number } | null {
    const video = this.video;
    if (!video || video.videoWidth === 0) return null;
    return { width: video.videoWidth, height: video.videoHeight };
  }

  getVideoElement(): HTMLVideoElement | null {
    return this.getCapabilities().frameAccess ? this.video : null;
  }

  on<K extends keyof SourceEvents>(event: K, handler: (payload: SourceEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }
}
