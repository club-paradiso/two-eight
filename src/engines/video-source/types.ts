import type { SourceKind } from '@/lib/types';

/**
 * One interface over every kind of video the studio can play.
 *
 * The important part is `capabilities`: features are switched on by what a source
 * can really do, never by its kind. A YouTube embed cannot give us pixels, so
 * anything that needs frames (pose analysis, thumbnails, waveform) reports
 * `false` and the UI explains why instead of pretending.
 */

export type PlaybackStatus = 'idle' | 'loading' | 'ready' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';

export type SourceErrorCode =
  /** The container/codec cannot be decoded by this browser (e.g. HEVC on a browser without it). */
  | 'unsupported'
  /** The file is damaged or truncated. */
  | 'decode'
  /** The bytes are not on this device any more (needs re-linking). */
  | 'missing'
  /** Network failure while loading a remote source or the YouTube player. */
  | 'network'
  /** The video owner does not allow playback outside youtube.com. */
  | 'embed-blocked'
  /** Removed, private or otherwise unavailable on the provider. */
  | 'unavailable'
  /** The browser refused to start playback without a user gesture. */
  | 'autoplay-blocked'
  | 'unknown';

export interface SourceError {
  code: SourceErrorCode;
  /** Technical detail for logs / the "details" disclosure. Never shown as the headline. */
  detail?: string;
}

export interface FrameStepInfo {
  /**
   * measured — frame duration observed from decoded frames on this device.
   * assumed  — no measurement yet; stepping uses a nominal 1/30 s.
   * none     — the source cannot be stepped (YouTube).
   */
  mode: 'measured' | 'assumed' | 'none';
  frameDurationSec: number | null;
}

export interface SourceCapabilities {
  /** Pixels can be drawn to a canvas: thumbnails, pose analysis, key poses, member focus. */
  frameAccess: boolean;
  /** The audio track can be decoded for waveform / BPM analysis. */
  audioAnalysis: boolean;
  /** Mirror / zoom / pan / rotate may be applied. Off for third-party embeds we must not alter. */
  visualTransform: boolean;
  /** The exact list of rates the source accepts, ascending. */
  rates: number[];
  /** Whether rates between the listed ones are accepted too (HTML video: yes; YouTube: no). */
  continuousRate: boolean;
  /** true / false, or null when the browser does not tell us. */
  preservesPitch: boolean | null;
  volumeControl: boolean;
  /** Plays without a network connection. */
  offline: boolean;
  /** The original bytes can be handed back to the user. */
  exportable: boolean;
  /** How precisely `seek` lands. */
  seekPrecision: 'frame' | 'keyframe-approx';
}

export interface SourceEvents {
  status: PlaybackStatus;
  error: SourceError;
  duration: number;
  rate: number;
  volume: { volume: number; muted: boolean };
  /** Natural size became known or changed (rotation metadata is already applied by the browser). */
  resize: { width: number; height: number };
  /** Capabilities can sharpen after load (e.g. YouTube reports its real rate list). */
  capabilities: SourceCapabilities;
  /** Fired after a seek has landed. */
  seeked: number;
}

export interface VideoSource {
  readonly kind: SourceKind;
  getCapabilities(): SourceCapabilities;

  /** Attaches the player to the DOM. Resolves once metadata is known (or rejects with a SourceError). */
  mount(container: HTMLElement): Promise<void>;
  destroy(): void;

  play(): Promise<void>;
  pause(): void;
  /** `precise` requests an exact landing where the source supports it; otherwise the fastest seek. */
  seek(timeSec: number, options?: { precise?: boolean }): void;

  /** Best available estimate of the media time right now, in seconds. */
  getCurrentTime(): number;
  /** 0 until known. */
  getDuration(): number;
  getStatus(): PlaybackStatus;
  getError(): SourceError | null;

  getRate(): number;
  /** Returns the rate actually applied (snapped to what the source supports). */
  setRate(rate: number): number;
  setPreservePitch(preserve: boolean): void;

  getVolume(): number;
  setVolume(volume: number): void;
  isMuted(): boolean;
  setMuted(muted: boolean): void;

  getFrameStep(): FrameStepInfo;
  getNaturalSize(): { width: number; height: number } | null;

  /** Only sources with `frameAccess`. */
  getVideoElement(): HTMLVideoElement | null;

  on<K extends keyof SourceEvents>(event: K, handler: (payload: SourceEvents[K]) => void): () => void;
}

/** The standard rate ladder offered in the UI; each source filters it to what it supports. */
export const STANDARD_RATES = [0.25, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

export const MIN_RATE = 0.25;
export const MAX_RATE = 2;

/** Picks the supported rate closest to the requested one. */
export function nearestRate(requested: number, caps: Pick<SourceCapabilities, 'rates' | 'continuousRate'>): number {
  const rates = caps.rates;
  if (rates.length === 0) return 1;
  const min = rates[0]!;
  const max = rates[rates.length - 1]!;
  if (caps.continuousRate) return Math.min(max, Math.max(min, requested));
  let best = rates[0]!;
  for (const rate of rates) {
    if (Math.abs(rate - requested) < Math.abs(best - requested) - 1e-9) best = rate;
  }
  return best;
}

/** Next slower / faster supported rate from the current one. */
export function stepRate(current: number, direction: 1 | -1, caps: Pick<SourceCapabilities, 'rates' | 'continuousRate'>): number {
  const ladder = (caps.continuousRate ? [...STANDARD_RATES] : caps.rates).filter(
    (rate) => rate >= (caps.rates[0] ?? MIN_RATE) - 1e-9 && rate <= (caps.rates[caps.rates.length - 1] ?? MAX_RATE) + 1e-9,
  );
  if (ladder.length === 0) return current;
  if (direction > 0) {
    return ladder.find((rate) => rate > current + 1e-6) ?? ladder[ladder.length - 1]!;
  }
  const slower = ladder.filter((rate) => rate < current - 1e-6);
  return slower[slower.length - 1] ?? ladder[0]!;
}
