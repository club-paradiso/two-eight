/**
 * `analyzeVideoPoses`: offline pose analysis of a reference video or a recording.
 *
 * Steps a HIDDEN <video> (never the one the user is watching) through `samplingSchedule`:
 * seek → wait for `seeked` AND, where `requestVideoFrameCallback` exists, for the seeked frame to
 * be presented (so the captured pixels are the frame at that time, not a stale one) → capture an
 * ImageBitmap → detect. Seeking/decoding of frame i+1 overlaps inference of frame i (at most one
 * frame in flight), every wait is an event or message, and the loop yields to the event loop
 * between frames, so the page stays responsive. Cancellable (AbortSignal), pausable
 * (PauseSignal), reports progress. Frames without a person are stored as `detected = 0`, zeros.
 */
import { PoseAbortError, PoseError, errorMessage, isAbortError, throwIfAborted } from './errors';
import { fitWithin, type PoseEstimator } from './estimator';
import type { PauseSignal } from './pause';
import { samplingSchedule } from './schedule';
import { MainPersonTracker } from './select';
import { PoseSequenceBuilder } from './sequence';
import { poseModelName, type PoseDetection, type PoseSequence } from './types';

export interface AnalyzeVideoOptions {
  estimator: PoseEstimator;
  /** Default 0. */
  startSec?: number;
  /** Default: the video's duration. */
  endSec?: number;
  /** Samples per second (e.g. `POSE_BUDGETS[profile].analysisFps`). */
  sampleFps: number;
  signal?: AbortSignal;
  /** From `createPauseController()`. */
  pause?: PauseSignal;
  /** Called after each frame: ratio 0..1, frames done, frames planned. */
  onProgress?: (ratio: number, framesDone: number, framesTotal: number) => void;
  /** Called after each frame with the selected person (null = nobody), e.g. for a live preview. */
  onFrame?: (timeSec: number, detection: PoseDetection | null) => void;
  /** Set when the pixels are a mirror image of the scene (selfie recording with the flip baked in). */
  mirrored?: boolean;
  /** Longest edge of captured frames, px. Default 512. */
  inputEdge?: number;
  /** Per-seek limit, ms. Default 10 000. */
  seekTimeoutMs?: number;
  /** Receives timing diagnostics when the analysis finishes. */
  onStats?: (stats: AnalyzeStats) => void;
}

export interface AnalyzeStats {
  frames: number;
  detectedFrames: number;
  elapsedMs: number;
  /** Frames analysed per wall-clock second. */
  framesPerSecond: number;
  medianSeekMs: number | null;
  /** Seeks confirmed by requestVideoFrameCallback vs. by the `seeked` event + short grace period. */
  rvfcFrames: number;
  fallbackFrames: number;
  durationSec: number;
  width: number;
  height: number;
}

/* ------------------------------------------------------------------ */
/* Hidden video                                                        */
/* ------------------------------------------------------------------ */

interface HiddenVideo {
  video: HTMLVideoElement;
  dispose(): void;
}

function waitForEvent(
  target: HTMLVideoElement,
  ok: string[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
  done: () => boolean = () => false,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (done()) {
      resolve();
      return;
    }
    const cleanup = () => {
      for (const name of ok) target.removeEventListener(name, onOk);
      target.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
    };
    const onOk = () => {
      if (ok.length > 1 && !done()) return;
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new PoseError('video-unreadable', 'The video could not be decoded.', [mediaErrorText(target)]));
    };
    const onAbort = () => {
      cleanup();
      reject(new PoseAbortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new PoseError('video-unreadable', 'The video did not respond in time.', [`waiting for ${ok.join('/')}`]));
    }, timeoutMs);
    for (const name of ok) target.addEventListener(name, onOk);
    target.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function mediaErrorText(video: HTMLVideoElement): string {
  const error = video.error;
  return error ? `MediaError ${error.code}${error.message ? `: ${error.message}` : ''}` : 'unknown media error';
}

async function openHiddenVideo(source: HTMLVideoElement | Blob, signal: AbortSignal | undefined): Promise<HiddenVideo> {
  let url: string;
  let revoke = false;
  const video = document.createElement('video');
  if (source instanceof Blob) {
    url = URL.createObjectURL(source);
    revoke = true;
  } else {
    url = source.currentSrc || source.src;
    if (!url) {
      throw new PoseError('video-unreadable', 'A live camera stream cannot be analysed offline; record it first.', ['video has no src (srcObject only)']);
    }
    if (source.crossOrigin !== null) video.crossOrigin = source.crossOrigin;
  }
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('aria-hidden', 'true');
  // In the DOM (Safari decodes nothing for detached videos), visually absent, not display:none
  // (some engines skip frame presentation for undisplayed elements).
  video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1';
  document.body.appendChild(video);
  const dispose = () => {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    if (revoke) URL.revokeObjectURL(url);
  };
  try {
    video.src = url;
    await waitForEvent(video, ['loadeddata'], 20_000, signal, () => video.readyState >= 2);
    if (!(video.videoWidth > 0 && video.videoHeight > 0)) {
      throw new PoseError('video-unreadable', 'The file has no video picture.', ['videoWidth/videoHeight = 0']);
    }
    return { video, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** MediaRecorder WebM files report duration = Infinity until the end has been read. */
async function resolveDuration(video: HTMLVideoElement, signal: AbortSignal | undefined): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  const done = () => Number.isFinite(video.duration) && video.duration > 0;
  const waiting = waitForEvent(video, ['durationchange', 'seeked'], 10_000, signal, done).catch(() => undefined);
  video.currentTime = 1e101;
  await waiting;
  const duration = video.duration;
  if (!(Number.isFinite(duration) && duration > 0)) {
    throw new PoseError('video-unreadable', 'The length of this video could not be determined.', [`duration = ${duration}`]);
  }
  return duration;
}

/**
 * Seeks and resolves once the frame at `t` is on screen. With rVFC: waits for the presented frame
 * (or 250 ms after `seeked` if no frame callback comes, e.g. the same frame as before).
 * Returns whether rVFC confirmed it.
 */
function seekFrame(video: HTMLVideoElement, t: number, timeoutMs: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const hasRvfc = typeof video.requestVideoFrameCallback === 'function';
    let seeked = false;
    let framed = false;
    let rvfcHandle = 0;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const finish = (viaRvfc: boolean) => {
      cleanup();
      resolve(viaRvfc);
    };
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (hasRvfc && !framed) video.cancelVideoFrameCallback(rvfcHandle);
    };
    const onSeeked = () => {
      seeked = true;
      if (!hasRvfc || framed) finish(framed);
      else grace = setTimeout(() => finish(false), 250);
    };
    const onError = () => {
      cleanup();
      reject(new PoseError('video-unreadable', 'The video could not be decoded at this point.', [mediaErrorText(video), `t = ${t}`]));
    };
    const onAbort = () => {
      cleanup();
      reject(new PoseAbortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new PoseError('video-unreadable', 'Seeking in the video timed out.', [`t = ${t}`]));
    }, timeoutMs);
    if (hasRvfc) {
      rvfcHandle = video.requestVideoFrameCallback(() => {
        framed = true;
        if (seeked) finish(true);
      });
    }
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    video.currentTime = t;
  });
}

function yieldToHost(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof scheduler?.yield === 'function') return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* ------------------------------------------------------------------ */
/* Main entry                                                          */
/* ------------------------------------------------------------------ */

export async function analyzeVideoPoses(source: HTMLVideoElement | Blob, options: AnalyzeVideoOptions): Promise<PoseSequence> {
  const { estimator, signal, pause } = options;
  throwIfAborted(signal);
  if (estimator.closed) throw new PoseError('closed', 'The pose estimator was closed.');
  const started = performance.now();
  const hidden = await openHiddenVideo(source, signal);
  const { video } = hidden;
  try {
    const durationSec = await resolveDuration(video, signal);
    const times = samplingSchedule({ startSec: options.startSec, endSec: options.endSec, fps: options.sampleFps, durationSec });
    const total = times.length;
    const width = video.videoWidth;
    const height = video.videoHeight;
    const edge = options.inputEdge ?? 512;
    const size = fitWithin(width, height, edge);
    const builder = new PoseSequenceBuilder(Math.max(1, total));
    const tracker = new MainPersonTracker({ aspect: width / height });
    const seekTimes: number[] = [];
    let rvfcFrames = 0;
    let fallbackFrames = 0;
    let done = 0;
    let inFlight: Promise<void> | null = null;

    const record = (t: number, detections: PoseDetection[]) => {
      const main = tracker.pick(detections);
      builder.append(t, main);
      done += 1;
      options.onFrame?.(t, main);
      options.onProgress?.(total > 0 ? done / total : 1, done, total);
    };

    try {
      for (const t of times) {
        throwIfAborted(signal);
        if (pause?.paused) {
          if (inFlight) await inFlight;
          inFlight = null;
          await pause.wait(signal);
        }
        const s0 = performance.now();
        const viaRvfc = await seekFrame(video, t, options.seekTimeoutMs ?? 10_000, signal);
        seekTimes.push(performance.now() - s0);
        if (viaRvfc) rvfcFrames += 1;
        else fallbackFrames += 1;
        let bitmap: ImageBitmap;
        try {
          bitmap = size
            ? await createImageBitmap(video, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'medium' })
            : await createImageBitmap(video);
        } catch (error) {
          throw new PoseError('video-unreadable', 'A frame of the video could not be read.', [errorMessage(error), `t = ${t}`]);
        }
        if (inFlight) await inFlight;
        throwIfAborted(signal);
        inFlight = estimator.detect(bitmap, t * 1000).then((detections) => record(t, detections));
        await yieldToHost();
      }
      if (inFlight) await inFlight;
    } catch (error) {
      // Let an in-flight frame settle so the estimator is idle when we return.
      if (inFlight) await inFlight.catch(() => undefined);
      if (isAbortError(error)) throw new PoseAbortError();
      throw error;
    }
    throwIfAborted(signal);

    const seq = builder.finalize({
      aspect: width / height,
      mirrored: options.mirrored ?? false,
      model: poseModelName(estimator.model),
      sampleFps: options.sampleFps,
    });
    if (options.onStats) {
      const elapsedMs = performance.now() - started;
      const sorted = [...seekTimes].sort((a, b) => a - b);
      options.onStats({
        frames: seq.times.length,
        detectedFrames: builder.detectedCount,
        elapsedMs,
        framesPerSecond: elapsedMs > 0 ? (seq.times.length * 1000) / elapsedMs : 0,
        medianSeekMs: sorted.length ? sorted[sorted.length >> 1]! : null,
        rvfcFrames,
        fallbackFrames,
        durationSec,
        width,
        height,
      });
    }
    return seq;
  } finally {
    hidden.dispose();
  }
}
