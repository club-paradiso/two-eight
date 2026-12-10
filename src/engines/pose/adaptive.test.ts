import { describe, expect, it } from 'vitest';
import { AdaptiveRateController } from './adaptive';

/** Simulates a camera presenting frames at `cameraHz` with one frame in flight at a time. */
function simulate(controller: AdaptiveRateController, latencyAt: (tMs: number) => number, durationMs: number, cameraHz = 30) {
  const period = 1000 / cameraHz;
  let busyUntil = -1;
  let pending: { done: number; latency: number } | null = null;
  const starts: number[] = [];
  for (let t = 0; t < durationMs; t += period) {
    if (pending && t >= pending.done) {
      controller.record(pending.latency);
      pending = null;
    }
    if (!controller.isDue(t) || t < busyUntil) continue;
    controller.markStarted(t);
    const latency = latencyAt(t);
    busyUntil = t + latency;
    pending = { done: t + latency, latency };
    starts.push(t);
  }
  return starts;
}

const rateOver = (starts: number[], from: number, to: number) => (starts.filter((s) => s >= from && s < to).length * 1000) / (to - from);

describe('AdaptiveRateController', () => {
  it('holds the target when inference is fast', () => {
    const c = new AdaptiveRateController({ targetFps: 15 });
    const starts = simulate(c, () => 10, 5000);
    expect(c.fps).toBe(15);
    expect(rateOver(starts, 1000, 5000)).toBeCloseTo(15, 0);
  });

  it('meets non-divisor targets on average (24 on a 30 Hz camera)', () => {
    const c = new AdaptiveRateController({ targetFps: 24 });
    const starts = simulate(c, () => 5, 5000);
    expect(rateOver(starts, 1000, 5000)).toBeGreaterThan(22);
    expect(rateOver(starts, 1000, 5000)).toBeLessThan(26);
  });

  it('drops the rate when inference is slower than the budget, then recovers', () => {
    const c = new AdaptiveRateController({ targetFps: 30 });
    const slow = (t: number) => (t < 5000 ? 100 : 8);
    simulate(c, slow, 4000);
    expect(c.fps).toBeLessThan(9); // ~ aim(0.675) × 1000 / 100
    expect(c.fps).toBeGreaterThanOrEqual(4);
    expect(c.adaptations).toBeGreaterThan(0);
    const c2 = new AdaptiveRateController({ targetFps: 30 });
    simulate(c2, slow, 20000);
    expect(c2.fps).toBe(30);
  });

  it('never goes below minFps', () => {
    const c = new AdaptiveRateController({ targetFps: 30, minFps: 5 });
    simulate(c, () => 1000, 30000);
    expect(c.fps).toBe(5);
  });

  it('setTargetFps respects measured latency', () => {
    const c = new AdaptiveRateController({ targetFps: 10 });
    for (let i = 0; i < 5; i += 1) c.record(50);
    c.setTargetFps(30);
    expect(c.targetFps).toBe(30);
    expect(c.fps).toBeCloseTo((0.675 * 1000) / 50, 5);
    expect(() => c.setTargetFps(0)).toThrow(RangeError);
  });
});
