import { describe, expect, it } from 'vitest';
import { MonotonicTimestamps } from './clock';
import { cacheSatisfies } from './cache';
import { planBackends, fitWithin } from './estimator';
import { createPauseController } from './pause';
import { LatencyWindow, RateMeter } from './stats';
import { installNetworkGuard, denyTelemetryHosts, sameOriginOnly } from './network-guard';
import { resolveAssetUrls } from './runtime';

describe('MonotonicTimestamps', () => {
  it('passes forward times, enforces a minimum step and bridges backward jumps', () => {
    const c = new MonotonicTimestamps(1000, 1);
    expect(c.map(0)).toBe(0);
    expect(c.map(100)).toBe(100);
    expect(c.map(100)).toBe(101); // duplicate
    const afterSeek = c.map(20); // seek back
    expect(afterSeek).toBe(1101);
    expect(c.map(53)).toBe(1134); // continues with the new offset
    expect(c.discontinuities).toBe(1);
  });

  it('handles negative first times', () => {
    const c = new MonotonicTimestamps();
    expect(c.map(-50)).toBe(0);
    expect(c.map(-40)).toBe(10);
  });
});

describe('LatencyWindow / RateMeter', () => {
  it('median and p95 over the last N', () => {
    const w = new LatencyWindow(10);
    expect(w.median()).toBeNull();
    for (let i = 1; i <= 20; i += 1) w.add(i);
    expect(w.count).toBe(10);
    expect(w.total).toBe(20);
    expect(w.median()).toBe(15.5);
    expect(w.percentile(95)).toBe(20);
    w.add(NaN);
    expect(w.total).toBe(20);
  });

  it('rate over a sliding window', () => {
    const r = new RateMeter(1000);
    for (let t = 0; t <= 2000; t += 100) r.tick(t);
    expect(r.rate(2000)).toBeCloseTo(10);
    expect(r.rate(5000)).toBe(0);
  });
});

describe('createPauseController', () => {
  it('waits while paused and resumes', async () => {
    const p = createPauseController();
    await p.wait();
    p.pause();
    let resumed = false;
    const waiting = p.wait().then(() => (resumed = true));
    await Promise.resolve();
    expect(resumed).toBe(false);
    p.resume();
    await waiting;
    expect(resumed).toBe(true);
  });

  it('rejects a paused wait on abort', async () => {
    const p = createPauseController(true);
    const ac = new AbortController();
    const waiting = p.wait(ac.signal);
    ac.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('planBackends', () => {
  const full = { worker: true, offscreenCanvas: true, createImageBitmap: true };
  it('orders worker before main, GPU before CPU', () => {
    expect(planBackends({}, full).attempts).toEqual(['worker-gpu', 'worker-cpu', 'main-gpu', 'main-cpu']);
  });
  it('respects preferences and environment, recording reasons', () => {
    expect(planBackends({ preferGpu: false }, full).attempts).toEqual(['worker-cpu', 'main-cpu']);
    expect(planBackends({ preferWorker: false }, full).attempts).toEqual(['main-gpu', 'main-cpu']);
    const noOffscreen = planBackends({}, { ...full, offscreenCanvas: false });
    expect(noOffscreen.attempts).toEqual(['main-gpu', 'main-cpu']);
    expect(noOffscreen.skipped.map((s) => s.backend)).toEqual(['worker-gpu', 'worker-cpu']);
    expect(noOffscreen.skipped[0]!.reason).toMatch(/OffscreenCanvas/);
  });
  it('skips GPU delegates on software WebGL unless allowed', () => {
    const sw = { ...full, glRenderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)' };
    const plan = planBackends({}, sw);
    expect(plan.attempts).toEqual(['worker-cpu', 'main-cpu']);
    expect(plan.skipped[0]!.reason).toMatch(/software-emulated/);
    expect(planBackends({ allowSoftwareGpu: true }, sw).attempts).toHaveLength(4);
    expect(planBackends({}, { ...full, glRenderer: 'ANGLE (Apple, Apple M2, OpenGL 4.1)' }).attempts).toHaveLength(4);
  });
});

describe('misc helpers', () => {
  it('fitWithin keeps aspect and only shrinks', () => {
    expect(fitWithin(1920, 1080, 512)).toEqual({ width: 512, height: 288 });
    expect(fitWithin(320, 240, 512)).toBeNull();
  });

  it('resolves self-hosted asset URLs', () => {
    const u = resolveAssetUrls('', 'full', 'http://localhost:3000/studio?id=1');
    expect(u.runtimeUrl).toBe('http://localhost:3000/mediapipe/vision_bundle.mjs');
    expect(u.wasmBaseUrl).toBe('http://localhost:3000/mediapipe/wasm');
    expect(u.modelUrl).toBe('http://localhost:3000/models/pose_landmarker_full.task');
    expect(resolveAssetUrls('/app/', 'lite', 'https://x.test/').modelUrl).toBe('https://x.test/app/models/pose_landmarker_lite.task');
  });

  it('cache matching rules', () => {
    const base = { model: 'lite' as const, sampleFps: 12, startSec: 0, endSec: 60 };
    expect(cacheSatisfies(base, base)).toBe(true);
    expect(cacheSatisfies({ ...base, model: 'full' }, base)).toBe(true);
    expect(cacheSatisfies(base, { ...base, model: 'full' })).toBe(false);
    expect(cacheSatisfies(base, { ...base, sampleFps: 15 })).toBe(false);
    expect(cacheSatisfies(base, { ...base, startSec: 10, endSec: 20 })).toBe(true);
    expect(cacheSatisfies({ ...base, startSec: 10, endSec: 20 }, base)).toBe(false);
  });

  it('network guard refuses blocked hosts and counts them', async () => {
    const calls: string[] = [];
    const scope = { fetch: (async (input: RequestInfo | URL) => { calls.push(String(input)); return new Response('ok'); }) as typeof fetch };
    const guard = installNetworkGuard(scope, sameOriginOnly('http://localhost:3000'), 'http://localhost:3000/w.js');
    await expect(scope.fetch('/models/pose_landmarker_lite.task')).resolves.toBeInstanceOf(Response);
    await expect(scope.fetch('https://odml.pa.googleapis.com/v1/log', { method: 'POST' })).rejects.toThrow(TypeError);
    expect(guard.blocked).toBe(1);
    expect(guard.blockedHosts).toEqual(['odml.pa.googleapis.com']);
    expect(calls).toEqual(['/models/pose_landmarker_lite.task']);
    expect(installNetworkGuard(scope, () => true, 'http://x')).toBe(guard);
    expect(denyTelemetryHosts(new URL('https://example.com/'))).toBe(true);
    expect(denyTelemetryHosts(new URL('https://odml.pa.googleapis.com/v1/log'))).toBe(false);
  });
});
