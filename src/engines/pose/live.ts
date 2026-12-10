/**
 * `createLivePoseTracker`: pose for a playing <video> (camera preview or file).
 *
 * Driven by `requestVideoFrameCallback` (one callback per presented frame; falls back to
 * requestAnimationFrame). At most ONE frame is in flight: frames presented while the model is
 * busy are skipped, never queued. `AdaptiveRateController` lowers the rate when inference is
 * slower than the frame budget and raises it again when there is headroom. Results go through
 * main-person selection (with continuity) and optional One-Euro smoothing.
 */
import { AdaptiveRateController, type AdaptiveRateOptions } from './adaptive';
import { PoseError, isPoseError } from './errors';
import type { PoseEstimator } from './estimator';
import { MainPersonTracker } from './select';
import { LandmarkSmoother, type OneEuroParams } from './smoothing';
import { LatencyWindow, RateMeter } from './stats';
import type { PoseBackend, PoseDetection } from './types';

export interface LiveResultInfo {
  /** Media time of the analysed frame in seconds when known (file playback), else null. */
  mediaTime: number | null;
  /** Capture → result, ms. */
  latencyMs: number;
}

export interface LiveTrackerStats {
  backend: PoseBackend;
  targetFps: number;
  /** Rate the controller currently aims for. */
  currentFps: number;
  /** Results per second actually delivered over the last second. */
  achievedFps: number;
  /** Model time per frame. Feed this to `refineProfileFromMeasurement`. */
  medianInferenceMs: number | null;
  p95InferenceMs: number | null;
  /** Capture → result (includes capture + messaging). */
  medianLatencyMs: number | null;
  frames: number;
  /** Presented frames skipped because one was still in flight. */
  skippedBusy: number;
  adaptations: number;
  errors: number;
}

export interface LivePoseTrackerOptions {
  estimator: PoseEstimator;
  targetFps: number;
  /** Selected person (smoothed unless `smoothing: false`), or null when nobody is visible. */
  onResult: (detection: PoseDetection | null, tMs: number, info: LiveResultInfo) => void;
  /** About once per `statsIntervalMs` (default 1000). */
  onStats?: (stats: LiveTrackerStats) => void;
  /** Non-fatal per-frame errors. After 10 consecutive failures the tracker stops itself. */
  onError?: (error: PoseError) => void;
  statsIntervalMs?: number;
  /** One-Euro parameters, or false for raw landmarks. Default: DEFAULT_ONE_EURO. */
  smoothing?: OneEuroParams | false;
  /** Overrides for the adaptive controller (defaults depend on the backend). */
  adaptive?: Omit<AdaptiveRateOptions, 'targetFps'>;
  /** Injected for tests. Default performance.now. */
  now?: () => number;
}

export interface LivePoseTracker {
  start(): void;
  stop(): void;
  setTargetFps(fps: number): void;
  readonly running: boolean;
  stats(): LiveTrackerStats;
}

type FrameScheduler = { request(cb: (now: number, mediaTime: number | null) => void): number; cancel(handle: number): void };

function frameScheduler(video: HTMLVideoElement): FrameScheduler {
  if (typeof video.requestVideoFrameCallback === 'function') {
    return {
      request: (cb) => video.requestVideoFrameCallback((now, metadata) => cb(now, metadata.mediaTime)),
      cancel: (handle) => video.cancelVideoFrameCallback(handle),
    };
  }
  return {
    request: (cb) => requestAnimationFrame((now) => cb(now, Number.isFinite(video.currentTime) ? video.currentTime : null)),
    cancel: (handle) => cancelAnimationFrame(handle),
  };
}

export function createLivePoseTracker(video: HTMLVideoElement, options: LivePoseTrackerOptions): LivePoseTracker {
  const { estimator } = options;
  const now = options.now ?? (() => performance.now());
  const mainThread = estimator.backend.startsWith('main');
  // A main-thread backend blocks the UI while inferring: keep it to ~45 % of each frame interval.
  const controller = new AdaptiveRateController({
    targetFps: options.targetFps,
    ...(mainThread ? { highWater: 0.6, lowWater: 0.3 } : {}),
    ...options.adaptive,
  });
  const scheduler = frameScheduler(video);
  const smoother = options.smoothing === false ? null : new LandmarkSmoother({ params: options.smoothing });
  const person = new MainPersonTracker();
  const latency = new LatencyWindow(120);
  const meter = new RateMeter(1000);
  const isMediaStream = () => video.srcObject !== null && typeof MediaStream !== 'undefined' && video.srcObject instanceof MediaStream;

  let running = false;
  let handle = 0;
  let inFlight = false;
  let frames = 0;
  let skippedBusy = 0;
  let errors = 0;
  let consecutiveErrors = 0;
  let lastStatsAt = 0;
  let generation = 0;

  const snapshot = (): LiveTrackerStats => {
    const est = estimator.stats();
    return {
      backend: estimator.backend,
      targetFps: controller.targetFps,
      currentFps: controller.fps,
      achievedFps: meter.rate(now()),
      medianInferenceMs: est.medianInferenceMs,
      p95InferenceMs: est.p95InferenceMs,
      medianLatencyMs: latency.median(),
      frames,
      skippedBusy,
      adaptations: controller.adaptations,
      errors,
    };
  };

  const schedule = () => {
    if (running) handle = scheduler.request(onFrame);
  };

  const onFrame = (frameNow: number, mediaTime: number | null) => {
    schedule();
    const t = now();
    if (options.onStats && t - lastStatsAt >= (options.statsIntervalMs ?? 1000)) {
      lastStatsAt = t;
      options.onStats(snapshot());
    }
    if (!controller.isDue(t)) return;
    if (inFlight) {
      skippedBusy += 1;
      return;
    }
    if (estimator.closed) {
      stop();
      return;
    }
    controller.markStarted(t);
    inFlight = true;
    const myGeneration = generation;
    const tMs = frameNow;
    const media = isMediaStream() ? null : mediaTime;
    estimator.detect(video, tMs).then(
      (detections) => {
        inFlight = false;
        if (myGeneration !== generation) return;
        const elapsed = now() - t;
        consecutiveErrors = 0;
        latency.add(elapsed);
        controller.record(elapsed);
        frames += 1;
        meter.tick(now());
        const chosen = person.pick(detections);
        const out = smoother ? smoother.smooth(chosen, tMs) : chosen;
        options.onResult(out, tMs, { mediaTime: media, latencyMs: elapsed });
      },
      (error: unknown) => {
        inFlight = false;
        if (myGeneration !== generation) return;
        if (isPoseError(error, 'frame-unavailable')) return;
        errors += 1;
        consecutiveErrors += 1;
        const poseError = isPoseError(error) ? error : new PoseError('inference-failed', 'Live pose detection failed.', [String(error)]);
        options.onError?.(poseError);
        if (poseError.code === 'closed' || consecutiveErrors >= 10) stop();
      },
    );
  };

  function start(): void {
    if (running) return;
    running = true;
    generation += 1;
    smoother?.reset();
    person.reset();
    schedule();
  }

  function stop(): void {
    if (!running) return;
    running = false;
    generation += 1;
    // A frame still in flight keeps `inFlight` set until it settles, so a quick restart never has two.
    scheduler.cancel(handle);
  }

  return {
    start,
    stop,
    setTargetFps(fps: number) {
      controller.setTargetFps(fps);
    },
    get running() {
      return running;
    },
    stats: snapshot,
  };
}
