/**
 * Adaptive inference rate for the live camera.
 *
 * The live tracker keeps at most ONE frame in flight. This controller decides (a) whether a
 * newly presented video frame should be sent (`isDue`) and (b) what the rate should be, from
 * the measured per-frame latency (`record`).
 *
 * Rule: utilisation u = latencyEMA × fps / 1000 (share of each frame interval spent waiting
 * for the model).
 *   - u > highWater for `downAfter` consecutive results → rate drops to aim × 1000 / latency
 *     (at least 10 % lower, never below `minFps`).
 *   - u < lowWater for `upAfter` consecutive results, below target → rate climbs, at most
 *     25 % per step, to min(target, aim × 1000 / latency).
 * Dropping is fast (3 results), climbing is slow (10 results), so a busy device settles
 * quickly and does not oscillate.
 *
 * Scheduling uses a due-time accumulator rather than "interval since last frame", so a target
 * that is not a divisor of the camera rate (e.g. 24 on a 30 Hz camera) is met on average
 * instead of being rounded down to every other frame.
 *
 * Pure: time is passed in, nothing here reads a clock.
 */

export interface AdaptiveRateOptions {
  targetFps: number;
  /** Floor for the adapted rate. Default min(4, target). */
  minFps?: number;
  /** Default 0.85. Main-thread backends should use a lower value (they block the UI while inferring). */
  highWater?: number;
  /** Default 0.5. */
  lowWater?: number;
  /** Utilisation aimed for when re-planning. Default (highWater + lowWater) / 2. */
  aim?: number;
  /** EMA weight of each new latency sample. Default 0.3. */
  emaAlpha?: number;
  /** Consecutive overloaded results before slowing down. Default 3. */
  downAfter?: number;
  /** Consecutive relaxed results before speeding up. Default 10. */
  upAfter?: number;
}

export type RateChange = 'down' | 'up' | null;

export class AdaptiveRateController {
  private target: number;
  private current: number;
  private readonly minFps: number;
  private readonly highWater: number;
  private readonly lowWater: number;
  private readonly aim: number;
  private readonly emaAlpha: number;
  private readonly downAfter: number;
  private readonly upAfter: number;
  private ema: number | null = null;
  private over = 0;
  private under = 0;
  private nextDue: number | null = null;
  private changes = 0;

  constructor(options: AdaptiveRateOptions) {
    this.target = sanitizeFps(options.targetFps);
    this.minFps = Math.min(this.target, options.minFps ?? 4);
    this.highWater = options.highWater ?? 0.85;
    this.lowWater = options.lowWater ?? 0.5;
    this.aim = options.aim ?? (this.highWater + this.lowWater) / 2;
    this.emaAlpha = options.emaAlpha ?? 0.3;
    this.downAfter = options.downAfter ?? 3;
    this.upAfter = options.upAfter ?? 10;
    this.current = this.target;
  }

  /** Current (adapted) rate, frames per second. */
  get fps(): number {
    return this.current;
  }

  get targetFps(): number {
    return this.target;
  }

  get intervalMs(): number {
    return 1000 / this.current;
  }

  /** Smoothed latency, or null before the first result. */
  get latencyMs(): number | null {
    return this.ema;
  }

  /** Number of rate changes so far. */
  get adaptations(): number {
    return this.changes;
  }

  setTargetFps(fps: number): void {
    this.target = sanitizeFps(fps);
    // Start the new target optimistically only if the measured latency allows it.
    const allowed = this.ema && this.ema > 0 ? (this.aim * 1000) / this.ema : this.target;
    this.current = clamp(Math.min(this.target, allowed), Math.min(this.minFps, this.target), this.target);
    this.over = 0;
    this.under = 0;
    this.nextDue = null;
  }

  /** Whether a frame presented at `nowMs` should be sent for inference (ignoring frames in flight). */
  isDue(nowMs: number): boolean {
    if (this.nextDue === null) return true;
    const slack = Math.min(4, this.intervalMs * 0.1);
    return nowMs >= this.nextDue - slack;
  }

  /** Call when a frame is actually sent. */
  markStarted(nowMs: number): void {
    const interval = this.intervalMs;
    if (this.nextDue === null || nowMs - this.nextDue > interval) this.nextDue = nowMs + interval;
    else this.nextDue += interval;
  }

  /** Feeds one measured latency (capture → result, ms). Returns the change made, if any. */
  record(latencyMs: number): RateChange {
    if (!Number.isFinite(latencyMs) || latencyMs < 0) return null;
    this.ema = this.ema === null ? latencyMs : this.ema + this.emaAlpha * (latencyMs - this.ema);
    const latency = Math.max(this.ema, 0.001);
    const utilisation = (latency * this.current) / 1000;
    if (utilisation > this.highWater) {
      this.under = 0;
      this.over += 1;
      if (this.over >= this.downAfter && this.current > this.minFps) {
        this.over = 0;
        const next = clamp((this.aim * 1000) / latency, this.minFps, this.current * 0.9);
        if (next < this.current) {
          this.current = next;
          this.changes += 1;
          return 'down';
        }
      }
      return null;
    }
    this.over = 0;
    if (utilisation < this.lowWater && this.current < this.target) {
      this.under += 1;
      if (this.under >= this.upAfter) {
        this.under = 0;
        const next = Math.min(this.target, (this.aim * 1000) / latency, this.current * 1.25);
        if (next > this.current) {
          this.current = next;
          this.changes += 1;
          return 'up';
        }
      }
      return null;
    }
    this.under = 0;
    return null;
  }
}

function sanitizeFps(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError(`fps must be a positive number (got ${fps})`);
  return Math.min(fps, 120);
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
