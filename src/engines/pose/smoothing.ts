/**
 * One-Euro filtering for live landmarks (Casiez, Roussel & Vogel, CHI 2012).
 *
 * Low speed → low cut-off → jitter removed; high speed → cut-off rises with the speed → little lag.
 * Only for display / live feedback. Offline sequences are stored raw so later analysis
 * (comparison, motion) sees the model output, not our filtering.
 */
import { makeDetection } from './geometry';
import { LANDMARK_COUNT, LM_STRIDE, WORLD_STRIDE, type PoseDetection } from './types';

export interface OneEuroParams {
  /** Hz. Cut-off at rest; lower = smoother when still. */
  minCutoff: number;
  /** Speed coefficient, in 1 / (units per second). Higher = less lag when moving fast. */
  beta: number;
  /** Hz. Cut-off for the speed estimate. */
  dCutoff: number;
}

/**
 * Tuned for normalised image coordinates (0..1) at 8–30 updates per second: a still dancer
 * gets ~1.5 Hz (steady skeleton), a limb crossing the frame in a second gets ~6.5 Hz (little lag).
 */
export const DEFAULT_ONE_EURO: OneEuroParams = { minCutoff: 1.5, beta: 5, dCutoff: 1 };

function alpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

/** Scalar One-Euro filter. */
export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  private t = 0;

  constructor(private readonly params: OneEuroParams = DEFAULT_ONE_EURO) {}

  /** `tSec` must increase; a non-increasing time restarts the filter at `value`. */
  filter(value: number, tSec: number): number {
    if (this.x === null || !(tSec > this.t)) {
      this.x = value;
      this.dx = 0;
      this.t = tSec;
      return value;
    }
    const dt = tSec - this.t;
    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.params.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.params.minCutoff + this.params.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    this.t = tSec;
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}

/** Vectorised One-Euro over a fixed number of channels. */
class ChannelFilter {
  private readonly x: Float64Array;
  private readonly dx: Float64Array;

  constructor(
    private readonly channels: number,
    private readonly params: OneEuroParams,
  ) {
    this.x = new Float64Array(channels);
    this.dx = new Float64Array(channels);
  }

  init(values: ArrayLike<number>, pick: (i: number) => number): void {
    for (let c = 0; c < this.channels; c += 1) {
      this.x[c] = values[pick(c)] ?? 0;
      this.dx[c] = 0;
    }
  }

  step(values: ArrayLike<number>, pick: (i: number) => number, dt: number, out: Float32Array): void {
    const aD = alpha(this.params.dCutoff, dt);
    for (let c = 0; c < this.channels; c += 1) {
      const index = pick(c);
      const value = values[index] ?? 0;
      const prev = this.x[c]!;
      const rawDx = (value - prev) / dt;
      const dx = this.dx[c]! + aD * (rawDx - this.dx[c]!);
      this.dx[c] = dx;
      const next = prev + alpha(this.params.minCutoff + this.params.beta * Math.abs(dx), dt) * (value - prev);
      this.x[c] = next;
      out[index] = next;
    }
  }
}

export interface LandmarkSmootherOptions {
  params?: OneEuroParams;
  /** A gap longer than this (ms) between frames restarts the filter instead of gliding. Default 500. */
  resetAfterMs?: number;
}

/**
 * Smooths x/y/z of the 33 image landmarks and the 33 world landmarks. Visibility passes through
 * unchanged. A missing detection (`null`) or a long gap restarts the filter, so the skeleton
 * never "glides" in from where it was before a dropout.
 */
export class LandmarkSmoother {
  private readonly params: OneEuroParams;
  private readonly resetAfterMs: number;
  private readonly image: ChannelFilter;
  private readonly world: ChannelFilter;
  private lastMs: number | null = null;
  private hadWorld = false;

  constructor(options: LandmarkSmootherOptions = {}) {
    this.params = options.params ?? DEFAULT_ONE_EURO;
    this.resetAfterMs = options.resetAfterMs ?? 500;
    this.image = new ChannelFilter(LANDMARK_COUNT * 3, this.params);
    this.world = new ChannelFilter(LANDMARK_COUNT * 3, this.params);
  }

  smooth(detection: PoseDetection | null, tMs: number): PoseDetection | null {
    if (!detection) {
      this.reset();
      return null;
    }
    const imagePick = (c: number) => Math.floor(c / 3) * LM_STRIDE + (c % 3);
    const worldPick = (c: number) => Math.floor(c / 3) * WORLD_STRIDE + (c % 3);
    const hasWorld = detection.world !== null;
    const dt = this.lastMs === null ? 0 : (tMs - this.lastMs) / 1000;
    if (this.lastMs === null || !(dt > 0) || dt * 1000 > this.resetAfterMs || hasWorld !== this.hadWorld) {
      this.image.init(detection.landmarks, imagePick);
      if (detection.world) this.world.init(detection.world, worldPick);
      this.lastMs = tMs;
      this.hadWorld = hasWorld;
      return detection;
    }
    const landmarks = new Float32Array(detection.landmarks);
    this.image.step(detection.landmarks, imagePick, dt, landmarks);
    let world: Float32Array | null = null;
    if (detection.world) {
      world = new Float32Array(detection.world);
      this.world.step(detection.world, worldPick, dt, world);
    }
    this.lastMs = tMs;
    return makeDetection(landmarks, world);
  }

  reset(): void {
    this.lastMs = null;
  }
}
