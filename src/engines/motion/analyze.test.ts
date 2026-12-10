import { describe, expect, it } from 'vitest';
import { makeDancer, poseTrack } from '@/engines/comparison/testing/synthetic-dancer';
import type { DancerAngles, DancerOptions } from '@/engines/comparison/testing/synthetic-dancer';
import { analyzeMotion } from './index';
import type { MotionAnalysis } from './index';

const DEG = Math.PI / 180;

/** Ground truth: four held poses with eased moves between them. */
const HOLDS = [
  { startSec: 0, endSec: 1, pose: {} },
  { startSec: 1.8, endSec: 3, pose: { leftShoulder: 150 * DEG, rightShoulder: 90 * DEG } },
  { startSec: 3.6, endSec: 4.6, pose: { leftShoulder: 40 * DEG, leftHip: 50 * DEG, leftKnee: 60 * DEG } },
  { startSec: 5.5, endSec: 7, pose: { rightShoulder: 160 * DEG, rightElbow: 80 * DEG, lean: 0.2 } },
];
const holdMoveHold = (o: Partial<DancerOptions> = {}) =>
  makeDancer({ durationSec: 7, adjust: poseTrack(HOLDS), ...o });

function report(label: string, m: MotionAnalysis): void {
  console.info(
    `[motion] ${label}: status=${m.status}${m.reason ? `/${m.reason}` : ''} character=${m.levels?.character ?? '-'} ` +
      `keyPoses=[${m.keyPoses.map((k) => `${k.reason}@${k.timeSec.toFixed(2)}`).join(', ')}] ` +
      `segments=[${m.segments.map((s) => `${s.kind} ${s.startSec.toFixed(2)}–${s.endSec.toFixed(2)}`).join(', ')}]`,
  );
}

describe('analyzeMotion — hold / move / hold', () => {
  it.each([
    ['30 fps, clean', {}],
    ['30 fps, landmark noise', { noiseSigma: 0.004, seed: 4 }],
    ['15 fps, landmark noise', { fps: 15, noiseSigma: 0.004, seed: 4 }],
    ['small and off-centre in the picture', { scale: 0.5, offsetX: 0.4, offsetY: -0.1, noiseSigma: 0.002, seed: 7 }],
  ] as const)('%s: holds, key poses and transitions where the ground truth has them', (label, options) => {
    const m = analyzeMotion(holdMoveHold(options));
    report(`hold-move-hold ${label}`, m);
    expect(m.status).toBe('ok');
    expect(m.validRatio).toBe(1);
    expect(m.levels?.character).toBe('varied');

    const holds = m.segments.filter((s) => s.kind === 'hold');
    const moves = m.segments.filter((s) => s.kind === 'move');
    expect(holds).toHaveLength(HOLDS.length);
    expect(moves).toHaveLength(HOLDS.length - 1);
    holds.forEach((h, i) => {
      // The eased moves are nearly still at their ends, so a hold may look ~0.15 s longer.
      expect(Math.abs(h.startSec - HOLDS[i]!.startSec)).toBeLessThan(0.2);
      expect(Math.abs(h.endSec - HOLDS[i]!.endSec)).toBeLessThan(0.2);
    });
    for (let i = 1; i < m.segments.length; i += 1) {
      expect(m.segments[i]!.startSec).toBe(m.segments[i - 1]!.endSec);
      expect(m.segments[i]!.kind).not.toBe(m.segments[i - 1]!.kind);
    }

    expect(m.keyPoses).toHaveLength(HOLDS.length);
    m.keyPoses.forEach((k, i) => {
      expect(k.reason).toBe('hold');
      expect(k.timeSec).toBeGreaterThanOrEqual(HOLDS[i]!.startSec);
      expect(k.timeSec).toBeLessThanOrEqual(HOLDS[i]!.endSec);
      expect(k.beatIndex).toBeNull();
      expect(k.score).toBeGreaterThan(0.5);
    });

    expect(m.transitions).toHaveLength(HOLDS.length - 1);
    m.transitions.forEach((t, i) => {
      expect(t.fromKeyPose).toBe(i);
      expect(t.toKeyPose).toBe(i + 1);
      expect(Math.abs(t.startSec - HOLDS[i]!.endSec)).toBeLessThan(0.2);
      expect(Math.abs(t.endSec - HOLDS[i + 1]!.startSec)).toBeLessThan(0.2);
    });

    // Intensity: high in the middle of each move, low in the middle of each hold.
    const at = (t: number): number => m.intensity[m.times.findIndex((x) => x >= t - 1e-6)]!;
    expect(at(1.4)).toBeGreaterThan(3 * at(0.5));
    expect(at(4.0)).toBeLessThan(at(3.3));
  });

  it('snaps key poses to nearby beats and keeps the detected time', () => {
    const beats = Array.from({ length: 15 }, (_, i) => 0.05 + i * 0.5);
    const m = analyzeMotion(holdMoveHold(), { beatTimesSec: beats });
    report('hold-move-hold with beats', m);
    expect(m.keyPoses).toHaveLength(4);
    for (const k of m.keyPoses) {
      expect(k.beatIndex).not.toBeNull();
      expect(k.timeSec).toBe(beats[k.beatIndex!]);
      // A hold snaps to a beat near where it starts (the arrival on the count) or inside it.
      expect(k.timeSec).toBeGreaterThanOrEqual(k.startSec - 0.15 - 1e-9);
      expect(k.timeSec).toBeLessThanOrEqual(k.endSec + 1e-9);
      expect(k.detectedSec).toBeGreaterThanOrEqual(k.startSec);
    }
    expect(new Set(m.keyPoses.map((k) => k.beatIndex)).size).toBe(4);
    // Beats too far away: nothing moves.
    const far = analyzeMotion(holdMoveHold(), { beatTimesSec: [20, 21], snapToleranceSec: 0.1 });
    expect(far.keyPoses.every((k) => k.beatIndex === null && k.timeSec === k.detectedSec)).toBe(true);
  });
});

describe('analyzeMotion — no invented key poses', () => {
  it.each([
    ['small jitter', 0.004],
    ['large jitter (4.5 % of the torso)', 0.01],
  ])('a still body with %s: one hold, no key poses, no transitions', (label, sigma) => {
    const m = analyzeMotion(makeDancer({ durationSec: 8, timeWarp: () => 2, noiseSigma: sigma, seed: 5 }));
    report(`still body, ${label}`, m);
    expect(m.status).toBe('ok');
    expect(m.levels?.character).toBe('still');
    expect(m.keyPoses).toEqual([]);
    expect(m.transitions).toEqual([]);
    expect(m.segments).toHaveLength(1);
    expect(m.segments[0]!.kind).toBe('hold');
  });

  it('too few usable frames: insufficient, no candidates, intensity null where the pose is missing', () => {
    const scattered = analyzeMotion(makeDancer({ durationSec: 8, detected: (f) => (f * 7919) % 10 >= 7 }));
    expect(scattered.status).toBe('insufficient');
    expect(scattered.reason).toBe('pose-not-visible');
    expect(scattered.keyPoses).toEqual([]);
    expect(scattered.segments).toEqual([]);

    const block = analyzeMotion(holdMoveHold({ detected: (_f, t) => t < 2.5 || t > 3.5 }));
    expect(block.status).toBe('ok');
    block.times.forEach((t, i) => {
      if (t > 2.55 && t < 3.45) expect(block.intensity[i]).toBeNull();
    });
    expect(block.intensity.filter((v) => v !== null).length).toBeGreaterThan(150);
    // No transition and no segment crosses the gap.
    for (const s of block.segments) expect(s.endSec <= 2.55 || s.startSec >= 3.45).toBe(true);
    for (const t of block.transitions) expect(t.endSec <= 2.55 || t.startSec >= 3.45).toBe(true);

    expect(analyzeMotion(makeDancer({ durationSec: 0.5 })).reason).toBe('too-short');
    expect(analyzeMotion({ ...makeDancer({ durationSec: 1 }), times: new Float32Array(0) }).status).toBe('insufficient');
  });
});

describe('analyzeMotion — continuous movement', () => {
  it('finds a key pose at every reversal of a swinging arm, with or without a full stop', () => {
    const still = poseTrack([{ startSec: 0, endSec: 100, pose: {} }]);
    const triangle = (t: number): number => {
      const x = (t / 2) % 1;
      return x < 0.5 ? 4 * x - 1 : 3 - 4 * x;
    };
    for (const noiseSigma of [0, 0.004]) {
      const m = analyzeMotion(
        makeDancer({
          durationSec: 6,
          noiseSigma,
          seed: 3,
          adjust: (a: DancerAngles, t: number) => {
            still(a, t);
            a.leftShoulder = 1.3 + 0.9 * triangle(t); // reverses sharply at 1, 2, 3, 4, 5 s
            a.leftElbow = 0.5 + 0.5 * triangle(t);
            a.rightShoulder = 0.3 + 2 * Math.PI * 0.4 * t; // keeps circling
            a.rightElbow = 0.6 + 2 * Math.PI * 0.3 * t;
            a.hipX = 0.3 * Math.sin(2 * Math.PI * 0.3 * t);
          },
        }),
      );
      report(`reversing arm, noise ${noiseSigma}`, m);
      expect(m.status).toBe('ok');
      for (const reversal of [1, 2, 3, 4, 5]) {
        const hit = m.keyPoses.find((k) => Math.abs(k.timeSec - reversal) <= 0.15);
        expect(hit, `key pose near ${reversal} s`).toBeDefined();
        expect(['pause', 'direction-change']).toContain(hit!.reason);
      }
      expect(m.segments).toEqual([expect.objectContaining({ kind: 'move', startSec: 0, endSec: 6 })]);
    }
  });

  it('a dance that never stops has pauses but no holds, spaced by the minimum gap', () => {
    const m = analyzeMotion(makeDancer({ durationSec: 8, noiseSigma: 0.006, seed: 9 }));
    report('continuous dance', m);
    expect(m.segments.every((s) => s.kind === 'move')).toBe(true);
    expect(m.keyPoses.length).toBeGreaterThan(0);
    expect(m.keyPoses.every((k) => k.reason !== 'hold')).toBe(true);
    for (let i = 1; i < m.keyPoses.length; i += 1) {
      expect(m.keyPoses[i]!.timeSec - m.keyPoses[i - 1]!.timeSec).toBeGreaterThanOrEqual(0.4 - 1e-6);
    }
    const capped = analyzeMotion(makeDancer({ durationSec: 8, noiseSigma: 0.006, seed: 9 }), { maxKeyPoses: 3 });
    expect(capped.keyPoses).toHaveLength(3);
  });

  it('is deterministic and does not depend on camera distance', () => {
    const a = analyzeMotion(holdMoveHold({ noiseSigma: 0.003, seed: 2 }));
    const b = analyzeMotion(holdMoveHold({ noiseSigma: 0.003, seed: 2 }));
    expect(b).toEqual(a);
    const far = analyzeMotion(holdMoveHold({ scale: 0.6 }));
    const near = analyzeMotion(holdMoveHold());
    expect(far.keyPoses.map((k) => k.timeSec)).toEqual(near.keyPoses.map((k) => k.timeSec));
    near.intensity.forEach((v, i) => {
      if (v !== null && v > 0.05) expect(far.intensity[i]!).toBeCloseTo(v, 1);
    });
  });
});
