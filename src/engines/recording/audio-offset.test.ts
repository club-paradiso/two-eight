import { describe, expect, it } from 'vitest';
import { crossCorrelate, estimateAudioOffset, onsetEnvelope } from './audio-offset';

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Click times with irregular gaps (like a real arrangement, unlike a metronome). */
function irregularClicks(seed: number, durationSec: number): number[] {
  const random = rng(seed);
  const times: number[] = [];
  for (let t = 0.2 + random() * 0.3; t < durationSec; t += 0.18 + random() * 0.5) times.push(t);
  return times;
}

/** Renders clicks (decaying 1.5 kHz bursts) at `rate`, shifted by `shiftSec`, with gain and white noise. */
function render(times: number[], rate: number, durationSec: number, options: { shiftSec?: number; gain?: number; noise?: number; seed?: number } = {}): Float32Array {
  const out = new Float32Array(Math.round(durationSec * rate));
  const shift = options.shiftSec ?? 0;
  const gain = options.gain ?? 1;
  for (const t0 of times) {
    const t = t0 + shift;
    if (t < 0) continue;
    const start = Math.ceil(t * rate);
    for (let i = start; i < Math.min(out.length, start + Math.round(0.04 * rate)); i++) {
      const dt = i / rate - t;
      out[i]! += gain * Math.sin(2 * Math.PI * 1500 * dt) * Math.exp(-dt * 120);
    }
  }
  if (options.noise) {
    const random = rng(options.seed ?? 99);
    for (let i = 0; i < out.length; i++) out[i]! += options.noise * (random() * 2 - 1);
  }
  return out;
}

describe('crossCorrelate', () => {
  it('matches the direct definition', () => {
    const a = [1, 2, 0, -1];
    const b = [0, 3, 1, 2, 5];
    const fast = crossCorrelate(a, b);
    for (let k = -(a.length - 1); k <= b.length - 1; k++) {
      let direct = 0;
      for (let t = 0; t < a.length; t++) if (t + k >= 0 && t + k < b.length) direct += a[t]! * b[t + k]!;
      expect(fast[k + a.length - 1]).toBeCloseTo(direct, 9);
    }
  });
});

describe('onsetEnvelope', () => {
  it('runs at the envelope rate whatever the sample rate, and peaks at clicks', () => {
    const times = [0.5, 1.25];
    for (const rate of [22050, 44100, 48000]) {
      const env = onsetEnvelope(render(times, rate, 2), rate);
      expect(env.length).toBe(400);
      const top = [...env].map((v, i) => [v, i] as const).sort((x, y) => y[0] - x[0]).slice(0, 2).map(([, i]) => i).sort((x, y) => x - y);
      expect(Math.abs(top[0]! - 100)).toBeLessThanOrEqual(1);
      expect(Math.abs(top[1]! - 250)).toBeLessThanOrEqual(1);
    }
    expect(onsetEnvelope(new Float32Array(48000), 48000).every((v) => v === 0)).toBe(true);
  });
});

describe('estimateAudioOffset', () => {
  const duration = 20;
  const times = irregularClicks(7, duration);

  it.each([0.237, -0.412, 1.003, 0])('recovers an offset of %s s within 10 ms', (offset) => {
    const ref = render(times, 44100, duration);
    const rec = render(times, 44100, duration, { shiftSec: offset });
    const result = estimateAudioOffset(ref, 44100, rec, 44100, { maxOffsetSec: 2 });
    expect(result.offsetSec).not.toBeNull();
    expect(Math.abs(result.offsetSec! - offset)).toBeLessThan(0.01);
    expect(result.confidence).toBeGreaterThan(0.8);
  });

  it('works across sample rates, levels and noise', () => {
    const ref = render(times, 44100, duration);
    const rec = render(times, 48000, duration, { shiftSec: 0.3137, gain: 0.2, noise: 0.03, seed: 3 });
    const result = estimateAudioOffset(ref, 44100, rec, 48000, { maxOffsetSec: 1 });
    expect(Math.abs(result.offsetSec! - 0.3137)).toBeLessThan(0.01);
    expect(result.confidence).toBeGreaterThan(0.5);
  });

  it('lowers confidence as noise buries the clicks (the lag may still be right)', () => {
    const ref = render(times, 44100, duration);
    const confidences = [0, 0.04, 0.08].map((noise) =>
      estimateAudioOffset(ref, 44100, render(times, 48000, duration, { shiftSec: 0.3137, gain: 0.2, noise, seed: 3 }), 48000, { maxOffsetSec: 1 }),
    );
    expect(confidences[0]!.confidence).toBeGreaterThan(confidences[2]!.confidence);
    expect(confidences[2]!.confidence).toBeLessThan(0.5);
    expect(confidences[2]!.correlation).toBeLessThan(confidences[0]!.correlation);
  });

  it('handles a take that starts inside the reference (search centred on the capture estimate)', () => {
    // Reference is 20 s; the take began at reference 6.0 s, so recordingTime = referenceTime - 6.0 (+ 80 ms latency).
    const ref = render(times, 44100, duration);
    const rec = render(times, 16000, 8, { shiftSec: -6.0 + 0.08, noise: 0.05 });
    const result = estimateAudioOffset(ref, 44100, rec, 16000, { expectedOffsetSec: -6.0, maxOffsetSec: 0.5 });
    expect(Math.abs(result.offsetSec! - -5.92)).toBeLessThan(0.01);
    expect(result.confidence).toBeGreaterThan(0.5);
  });

  it('honours start times of decoded windows', () => {
    // Only reference 5..15 s was decoded; the recording array starts at take time 0.
    const ref = render(times, 44100, duration).slice(5 * 44100, 15 * 44100);
    const rec = render(times, 44100, 8, { shiftSec: -7 });
    const result = estimateAudioOffset(ref, 44100, rec, 44100, { refStartSec: 5, expectedOffsetSec: -7.1, maxOffsetSec: 0.5 });
    expect(Math.abs(result.offsetSec! - -7)).toBeLessThan(0.01);
  });

  it('reports low confidence for unrelated audio', () => {
    const ref = render(times, 44100, duration);
    const other = render(irregularClicks(1234, duration), 44100, duration);
    expect(estimateAudioOffset(ref, 44100, other, 44100, { maxOffsetSec: 2 }).confidence).toBeLessThan(0.3);
    const random = rng(5);
    const noise = Float32Array.from({ length: duration * 22050 }, () => random() * 2 - 1);
    expect(estimateAudioOffset(ref, 44100, noise, 22050, { maxOffsetSec: 2 }).confidence).toBeLessThan(0.3);
  });

  it('reports low confidence for a strictly periodic click track (ambiguous lag)', () => {
    const metronome = Array.from({ length: 40 }, (_, i) => 0.5 + i * 0.5);
    const ref = render(metronome, 44100, duration);
    const rec = render(metronome, 44100, duration, { shiftSec: 0.12 });
    const result = estimateAudioOffset(ref, 44100, rec, 44100, { maxOffsetSec: 2 });
    expect(result.runnerUp).toBeGreaterThan(0.8 * result.correlation);
    expect(result.confidence).toBeLessThan(0.3);
  });

  it('reports low confidence when the true offset is outside the search range', () => {
    const ref = render(times, 44100, duration);
    const rec = render(times, 44100, duration, { shiftSec: 1.5 });
    expect(estimateAudioOffset(ref, 44100, rec, 44100, { maxOffsetSec: 0.5 }).confidence).toBeLessThan(0.3);
  });

  it('measures nothing on silence or empty input', () => {
    const silence = new Float32Array(44100 * 5);
    const ref = render(times, 44100, duration);
    expect(estimateAudioOffset(ref, 44100, silence, 44100).offsetSec).toBeNull();
    expect(estimateAudioOffset(new Float32Array(0), 44100, ref, 44100)).toEqual({ offsetSec: null, confidence: 0, correlation: 0, runnerUp: 0 });
  });
});
