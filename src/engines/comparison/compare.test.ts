import { describe, expect, it } from 'vitest';
import type { PoseSequence } from '@/engines/pose/types';
import { comparePoses } from './index';
import type { CompareOptions, ComparisonResult, CountLabeller, FeedbackItem } from './index';
import { makeDancer } from './testing/synthetic-dancer';
import type { DancerOptions } from './testing/synthetic-dancer';

const DEG = Math.PI / 180;
const RANGE: CompareOptions = { refStartSec: 0, refEndSec: 8 };
const dancer = (o: Partial<DancerOptions> = {}): PoseSequence => makeDancer({ durationSec: 8, ...o });

/** Eight-counts at 120 BPM starting at t = 0, like the app's beat grid would label them. */
const countAt: CountLabeller = (t) =>
  t < 0 ? null : { count: (Math.floor(t / 0.5 + 1e-9) % 8) + 1, phrase: Math.floor(t / 4 + 1e-9) + 1 };

/** One line per scenario for the record (measured values, not assertions). */
function report(label: string, r: ComparisonResult): void {
  const f = (v: number | null | undefined, digits = 3): string => (v === null || v === undefined ? 'null' : v.toFixed(digits));
  const items = r.feedback
    .map((x) => `${x.kind}(${x.part ?? 'body'}/${x.joint ?? '-'} ${f(x.value, 2)}${x.unit} @${f(x.refStartSec, 2)}–${f(x.refEndSec, 2)})`)
    .join(', ');
  console.info(
    `[compare] ${label}: status=${r.status}${r.reason ? `/${r.reason}` : ''} valid=${f(r.validFrameRatio, 2)} ` +
      `lag=${f(r.timing.globalLagSec)}s conf=${f(r.timing.confidence, 2)} overall=${f(r.shape.overall)} ` +
      `upper=${f(r.shape.upperBody)} lower=${f(r.shape.lowerBody)} feedback=[${items}]`,
  );
}

function shapeItems(r: ComparisonResult): FeedbackItem[] {
  return r.feedback.filter((f) => f.kind === 'shape-angle');
}

describe('comparePoses — synthetic ground truth', () => {
  const reference = dancer();

  it('identical dance: near-perfect similarity, zero lag, no feedback', () => {
    const r = comparePoses(reference, dancer(), RANGE);
    report('identical', r);
    expect(r.status).toBe('ok');
    expect(r.reason).toBeUndefined();
    expect(r.validFrameRatio).toBeCloseTo(1, 5);
    expect(Math.abs(r.timing.globalLagSec!)).toBeLessThan(0.01);
    expect(r.timing.confidence).toBeGreaterThan(0.9);
    expect(r.shape.overall).toBeGreaterThan(0.99);
    expect(r.shape.upperBody).toBeGreaterThan(0.99);
    expect(r.shape.lowerBody).toBeGreaterThan(0.99);
    for (const part of Object.values(r.shape.parts)) expect(part.similarity).toBeGreaterThan(0.99);
    expect(r.feedback).toEqual([]);
    expect(r.review).toEqual([]);
    expect(r.curve).toHaveLength(32);
    expect(r.curve.every((c) => c.similarity !== null && c.similarity > 0.98)).toBe(true);
    expect(r.method.version).toMatch(/^pose-compare\//);
    expect(r.method.description.length).toBeGreaterThan(50);
  });

  it('same dance 0.2 s late: lag ≈ +0.2 s, shape still high, one timing finding', () => {
    const r = comparePoses(reference, dancer({ delaySec: 0.2 }), RANGE);
    report('late 0.2 s', r);
    expect(r.status).toBe('ok');
    expect(r.timing.globalLagSec).not.toBeNull();
    expect(Math.abs(r.timing.globalLagSec! - 0.2)).toBeLessThan(0.02);
    expect(r.timing.confidence).toBeGreaterThan(0.8);
    expect(r.shape.overall).toBeGreaterThan(0.98);
    expect(shapeItems(r)).toEqual([]);
    const late = r.feedback.filter((f) => f.kind === 'timing-late');
    expect(late).toHaveLength(1);
    const item = late[0]!;
    expect(item.category).toBe('timing');
    expect(item.unit).toBe('sec');
    expect(item.value).toBeCloseTo(0.2, 1);
    expect(item.evidence.lagSec).toBeCloseTo(0.2, 1);
    expect(item.part).toBeNull();
    // Evidence on both time axes: the user's matching stretch is 0.2 s later.
    expect(item.userStartSec - item.refStartSec).toBeCloseTo(0.2, 1);
    expect(r.feedback.some((f) => f.kind === 'timing-early')).toBe(false);
    expect(r.review.some((v) => v.reason === 'timing')).toBe(true);
  });

  it('same dance 0.15 s early: negative lag, timing-early', () => {
    const r = comparePoses(reference, dancer({ delaySec: -0.15 }), RANGE);
    report('early 0.15 s', r);
    expect(Math.abs(r.timing.globalLagSec! + 0.15)).toBeLessThan(0.02);
    expect(r.feedback.map((f) => f.kind)).toContain('timing-early');
    expect(r.feedback.map((f) => f.kind)).not.toContain('timing-late');
    expect(r.shape.overall).toBeGreaterThan(0.98);
  });

  it('left arm held 40° lower from 3 s to 5 s: pinpoints arm, shoulder, window and angle', () => {
    const user = dancer({
      adjust: (a, t) => {
        if (t >= 3 && t < 5) a.leftShoulder -= 40 * DEG;
      },
    });
    const r = comparePoses(reference, user, { ...RANGE, countAt });
    report('left arm 40° lower 3–5 s', r);
    expect(r.status).toBe('ok');
    expect(Math.abs(r.timing.globalLagSec!)).toBeLessThan(0.02);
    expect(r.feedback.filter((f) => f.category === 'timing')).toEqual([]);

    const items = shapeItems(r);
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.part).toBe('leftArm');
    expect(item.joint).toBe('leftShoulder');
    expect(item.segment).toBe('leftUpperArm');
    expect(item.unit).toBe('deg');
    expect(item.value).toBeGreaterThan(32);
    expect(item.value).toBeLessThan(48);
    expect(item.evidence.jointAngleDiffDeg).toBeGreaterThan(32);
    expect(item.evidence.jointAngleDiffDeg).toBeLessThan(48);
    expect(item.evidence.direction).toBe('lower');
    expect(Math.abs(item.refStartSec - 3)).toBeLessThan(0.3);
    expect(Math.abs(item.refEndSec - 5)).toBeLessThan(0.3);
    expect(Math.abs(item.userStartSec - item.refStartSec)).toBeLessThan(0.15);
    expect(item.confidence).toBeGreaterThan(0.8);
    // Counts at 120 BPM: 3 s is count 7 of phrase 1, 5 s is count 3 of phrase 2.
    expect(item.countStart).toEqual({ count: 7, phrase: 1 });
    expect(item.countEnd?.phrase).toBe(2);

    expect(r.shape.parts.leftArm.similarity!).toBeLessThan(r.shape.parts.rightArm.similarity! - 0.05);
    const worst = r.curve.reduce((a, b) => ((b.similarity ?? 1) < (a.similarity ?? 1) ? b : a));
    expect(worst.timeSec).toBeGreaterThan(3);
    expect(worst.timeSec).toBeLessThan(5);
    expect(r.review.some((v) => v.reason === 'shape' && v.startSec < 3.3 && v.endSec > 4.7)).toBe(true);
  });

  it('the same arm error is still found with landmark noise on both sides', () => {
    const r = comparePoses(
      dancer({ noiseSigma: 0.006, seed: 2 }),
      dancer({
        noiseSigma: 0.006,
        seed: 3,
        adjust: (a, t) => {
          if (t >= 3 && t < 5) a.leftShoulder -= 40 * DEG;
        },
      }),
      RANGE,
    );
    report('left arm 40° lower, noisy', r);
    const items = shapeItems(r);
    expect(items).toHaveLength(1);
    expect(items[0]!.joint).toBe('leftShoulder');
    expect(items[0]!.value).toBeGreaterThan(30);
    expect(items[0]!.value).toBeLessThan(50);
    expect(Math.abs(items[0]!.refStartSec - 3)).toBeLessThan(0.35);
    expect(Math.abs(items[0]!.refEndSec - 5)).toBeLessThan(0.35);
  });

  it('a more bent right elbow is attributed to the elbow, not the shoulder', () => {
    const user = dancer({
      adjust: (a, t) => {
        if (t >= 2 && t < 4.5) a.rightElbow += 45 * DEG;
      },
    });
    const r = comparePoses(reference, user, RANGE);
    report('right elbow +45° 2–4.5 s', r);
    const items = shapeItems(r);
    expect(items.length).toBeGreaterThanOrEqual(1);
    const item = items[0]!;
    expect(item.part).toBe('rightArm');
    expect(item.joint).toBe('rightElbow');
    expect(item.segment).toBe('rightForearm');
    expect(item.value).toBeGreaterThan(35);
    expect(item.value).toBeLessThan(55);
    expect(item.refStartSec).toBeLessThan(2.4);
    expect(item.refEndSec).toBeGreaterThan(4.1);
  });

  it('only measured noise on both sides: high similarity and no feedback', () => {
    const r = comparePoses(dancer({ noiseSigma: 0.01, seed: 11 }), dancer({ noiseSigma: 0.01, seed: 29 }), RANGE);
    report('noise only (σ = 4.5 % of torso)', r);
    expect(r.status).toBe('ok');
    expect(r.shape.overall).toBeGreaterThan(0.93);
    expect(Math.abs(r.timing.globalLagSec!)).toBeLessThan(0.02);
    expect(r.feedback).toEqual([]);
  });

  it('a different choreography scores clearly lower and has no confident lag', () => {
    const r = comparePoses(reference, dancer({ variant: 1 }), RANGE);
    report('unrelated choreography', r);
    expect(r.status).toBe('ok');
    expect(r.shape.overall).toBeLessThan(0.9);
    expect(r.timing.globalLagSec === null || r.timing.confidence < 0.5).toBe(true);
    expect(shapeItems(r).length).toBeGreaterThan(0);
  });
});

describe('comparePoses — mirroring', () => {
  const reference = dancer();
  const mirroredPerformance = dancer({ mirror: true });

  it('a mirrored performance matches when the engine is told', () => {
    const r = comparePoses(reference, mirroredPerformance, { ...RANGE, userMirrored: true });
    report('mirrored, userMirrored: true', r);
    expect(r.status).toBe('ok');
    expect(r.method.mirroredUser).toBe(true);
    expect(r.shape.overall).toBeGreaterThan(0.99);
    expect(Math.abs(r.timing.globalLagSec!)).toBeLessThan(0.01);
    expect(r.feedback).toEqual([]);
  });

  it('a recording whose pixels are flipped (PoseSequence.mirrored) is unflipped automatically', () => {
    const flippedPixels: PoseSequence = { ...mirroredPerformance, mirrored: true };
    const r = comparePoses(reference, flippedPixels, RANGE);
    expect(r.method.mirroredUser).toBe(true);
    expect(r.shape.overall).toBeGreaterThan(0.99);
    // Both flips together cancel out.
    const both = comparePoses(reference, { ...dancer(), mirrored: true }, { ...RANGE, userMirrored: true });
    expect(both.method.mirroredUser).toBe(false);
    expect(both.shape.overall).toBeGreaterThan(0.99);
  });

  it('a mirrored performance compared as-is is detectably worse', () => {
    const told = comparePoses(reference, mirroredPerformance, { ...RANGE, userMirrored: true });
    const untold = comparePoses(reference, mirroredPerformance, RANGE);
    report('mirrored, not told', untold);
    expect(untold.status).toBe('ok');
    expect(untold.shape.overall!).toBeLessThan(0.8);
    expect(told.shape.overall! - untold.shape.overall!).toBeGreaterThan(0.2);
    expect(shapeItems(untold).some((f) => f.part === 'leftArm' || f.part === 'rightArm')).toBe(true);
  });
});

describe('comparePoses — refuses instead of guessing', () => {
  const reference = dancer();

  it('70 % of the user frames undetected (scattered) → insufficient / pose-not-visible', () => {
    const r = comparePoses(reference, dancer({ detected: (f) => (f * 7919) % 10 >= 7 }), RANGE);
    report('70 % undetected, scattered', r);
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('pose-not-visible');
    expect(r.userValidRatio).toBeLessThan(0.4);
    expect(r.shape.overall).toBeNull();
    expect(r.shape.upperBody).toBeNull();
    expect(r.shape.lowerBody).toBeNull();
    expect(Object.values(r.shape.parts).every((p) => p.similarity === null)).toBe(true);
    expect(r.timing.globalLagSec).toBeNull();
    expect(r.curve).toEqual([]);
    expect(r.feedback).toEqual([]);
    expect(r.review).toEqual([]);
  });

  it('70 % of the user frames undetected (one block) → insufficient / pose-not-visible', () => {
    const r = comparePoses(reference, dancer({ detected: (_f, t) => t >= 5.6 }), RANGE);
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('pose-not-visible');
  });

  it('user joints with low visibility count as not visible', () => {
    const r = comparePoses(reference, dancer({ visibility: () => 0.2 }), RANGE);
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('pose-not-visible');
  });

  it('no usable reference → reference-unavailable', () => {
    const r = comparePoses(dancer({ detected: () => false }), dancer(), RANGE);
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('reference-unavailable');
    const empty = comparePoses({ ...reference, times: new Float32Array(0), detected: new Uint8Array(0) }, dancer(), RANGE);
    expect(empty.reason).toBe('reference-unavailable');
  });

  it('both visible but never at the same time → low-confidence', () => {
    const r = comparePoses(
      dancer({ detected: (_f, t) => t < 4 }),
      dancer({ detected: (_f, t) => t >= 4 }),
      { ...RANGE, minValidRatio: 0.3 },
    );
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('low-confidence');
  });

  it('a range shorter than 1 s → too-short', () => {
    expect(comparePoses(reference, dancer(), { refStartSec: 2, refEndSec: 2.8 }).reason).toBe('too-short');
    expect(comparePoses(reference, dancer(), { refStartSec: 2, refEndSec: Number.NaN }).reason).toBe('too-short');
  });

  it('legs not visible: legs get no score, arms are still compared', () => {
    const r = comparePoses(reference, dancer({ visibility: (j) => (j >= 25 ? 0.1 : undefined) }), RANGE);
    report('user legs invisible', r);
    expect(r.status).toBe('ok');
    expect(r.shape.parts.leftLeg.similarity).toBeNull();
    expect(r.shape.parts.rightLeg.similarity).toBeNull();
    expect(r.shape.lowerBody).toBeNull();
    expect(r.shape.upperBody).toBeGreaterThan(0.99);
    expect(r.shape.parts.leftArm.confidence).toBeGreaterThan(r.shape.parts.leftLeg.confidence);
  });
});

describe('comparePoses — camera angle', () => {
  const reference = dancer();

  it.each([
    ['user turned 70° side-on', { yaw: 70 * DEG }],
    ['user filmed from far above (vertical squeeze 0.5)', { verticalScale: 0.5 }],
    ['user seen from behind', { facingAway: true }],
  ] as const)('%s → camera-angle-mismatch', (label, options) => {
    const r = comparePoses(reference, dancer(options), RANGE);
    report(label, r);
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('camera-angle-mismatch');
    expect(r.shape.overall).toBeNull();
    expect(r.feedback).toEqual([]);
  });

  it('natural differences in build and a moderate turn are still compared', () => {
    const build = comparePoses(
      reference,
      dancer({ build: { shoulderWidth: 1.2, hipWidth: 1.15, upperArm: 0.9, forearm: 1.1, thigh: 1.1, shin: 0.9 } }),
      RANGE,
    );
    report('different build', build);
    expect(build.status).toBe('ok');
    expect(build.shape.overall).toBeGreaterThan(0.99);
    const turned = comparePoses(reference, dancer({ yaw: 30 * DEG }), RANGE);
    report('turned 30°', turned);
    expect(turned.status).toBe('ok');
    expect(turned.shape.overall).toBeGreaterThan(0.95);
  });

  it('camera distance, framing and frame aspect do not matter', () => {
    const r = comparePoses(reference, dancer({ scale: 0.6, offsetX: -0.3, offsetY: 0.12, aspect: 9 / 16 }), RANGE);
    expect(r.status).toBe('ok');
    expect(r.shape.overall).toBeGreaterThan(0.99);
    expect(Math.abs(r.timing.globalLagSec!)).toBeLessThan(0.01);
  });
});

describe('comparePoses — sampling, durations and alignment', () => {
  const reference = dancer();

  it('15 fps user against a 30 fps reference, 0.2 s late', () => {
    const r = comparePoses(reference, dancer({ fps: 15, delaySec: 0.2 }), RANGE);
    report('15 fps vs 30 fps, late 0.2 s', r);
    expect(r.status).toBe('ok');
    expect(r.method.resampleFps).toBe(15);
    expect(Math.abs(r.timing.globalLagSec! - 0.2)).toBeLessThan(0.03);
    expect(r.shape.overall).toBeGreaterThan(0.97);
  });

  it('a user recording shorter than the range is compared where it exists', () => {
    const r = comparePoses(reference, dancer({ durationSec: 6 }), RANGE);
    report('user covers 6 of 8 s', r);
    expect(r.status).toBe('ok');
    expect(r.userValidRatio).toBeGreaterThan(0.7);
    expect(r.userValidRatio).toBeLessThan(0.8);
    expect(r.shape.overall).toBeGreaterThan(0.99);
    expect(r.curve.filter((c) => c.timeSec > 6.2).every((c) => c.similarity === null)).toBe(true);
    expect(r.shape.confidence).toBeLessThan(0.8);
  });

  it('a user recording covering less than half the range is refused', () => {
    const r = comparePoses(reference, dancer({ durationSec: 3.5 }), RANGE);
    expect(r.status).toBe('insufficient');
    expect(r.reason).toBe('pose-not-visible');
  });

  it('a known capture offset is applied, and the residual lag is measured on top of it', () => {
    // The user's clip starts at 10 s on its own clock and dances 0.15 s behind that offset.
    const user = dancer({ startSec: 10, delaySec: 10.15 });
    const r = comparePoses(reference, user, { ...RANGE, offsetSec: 10 });
    report('offset 10 s + 0.15 s late', r);
    expect(r.status).toBe('ok');
    expect(Math.abs(r.timing.globalLagSec! - 0.15)).toBeLessThan(0.02);
    expect(r.shape.overall).toBeGreaterThan(0.98);
    const late = r.feedback.find((f) => f.kind === 'timing-late')!;
    expect(late.userStartSec).toBeCloseTo(late.refStartSec + 10.15, 1);
  });

  it('a sub-range of the reference can be compared', () => {
    const r = comparePoses(reference, dancer({ delaySec: 0.1 }), { refStartSec: 2, refEndSec: 6 });
    expect(r.status).toBe('ok');
    expect(Math.abs(r.timing.globalLagSec! - 0.1)).toBeLessThan(0.02);
    expect(r.curve[0]!.timeSec).toBeCloseTo(2.125, 5);
  });

  it('lateness in one passage is a local timing finding, not a shape error', () => {
    // 0.25 s behind from about 4.3 s to 6.2 s, on time elsewhere.
    const warp = (t: number): number => (t > 4 && t < 6.5 ? t - 0.25 * Math.min(1, (t - 4) / 0.3, (6.5 - t) / 0.3) : t);
    const r = comparePoses(reference, dancer({ timeWarp: warp }), { ...RANGE, countAt });
    report('0.25 s late in 4–6.5 s only', r);
    expect(r.status).toBe('ok');
    expect(shapeItems(r)).toEqual([]);
    const late = r.feedback.filter((f) => f.kind === 'timing-late');
    expect(late).toHaveLength(1);
    expect(late[0]!.refStartSec).toBeGreaterThanOrEqual(3.9);
    expect(late[0]!.refEndSec).toBeLessThanOrEqual(7.1);
    expect(late[0]!.value).toBeGreaterThan(0.15);
    expect(late[0]!.value).toBeLessThan(0.3);
    expect(late[0]!.countStart).not.toBeNull();
    // Windows follow the counts: 4 beats of 0.5 s.
    expect(r.timing.windows.map((w) => [w.startSec, w.endSec])).toEqual([
      [0, 2],
      [2, 4],
      [4, 6],
      [6, 8],
    ]);
    expect(r.shape.overall).toBeGreaterThan(0.97);
  });

  it('beat times given directly define the timing windows', () => {
    const beats = Array.from({ length: 17 }, (_, i) => 0.25 + i * 0.45);
    const r = comparePoses(reference, dancer(), { ...RANGE, beatTimesSec: beats });
    expect(r.timing.windows[0]!.startSec).toBeCloseTo(0.25, 5);
    expect(r.timing.windows[0]!.endSec).toBeCloseTo(0.25 + 4 * 0.45, 5);
  });
});

describe('comparePoses — determinism and cost', () => {
  it('the same input gives exactly the same result', () => {
    const make = () =>
      comparePoses(
        dancer({ noiseSigma: 0.005, seed: 4 }),
        dancer({
          noiseSigma: 0.005,
          seed: 5,
          delaySec: 0.12,
          adjust: (a, t) => {
            if (t > 2 && t < 3.5) a.rightShoulder += 35 * DEG;
          },
        }),
        { ...RANGE, countAt },
      );
    const a = make();
    const b = make();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(b).toEqual(a);
  });

  it('60 s at 15 fps compares in well under a second or two', () => {
    const reference = makeDancer({ durationSec: 60, fps: 15, noiseSigma: 0.004, seed: 1 });
    const user = makeDancer({ durationSec: 60, fps: 15, noiseSigma: 0.004, seed: 2, delaySec: 0.1 });
    comparePoses(reference, user, { refStartSec: 0, refEndSec: 10 }); // warm-up (JIT)
    const runs: number[] = [];
    let result: ComparisonResult | null = null;
    for (let i = 0; i < 3; i += 1) {
      const t0 = performance.now();
      result = comparePoses(reference, user, { refStartSec: 0, refEndSec: 60, countAt });
      runs.push(performance.now() - t0);
    }
    runs.sort((x, y) => x - y);
    console.info(
      `[compare] runtime 60 s @ 15 fps: median ${runs[1]!.toFixed(1)} ms (runs ${runs.map((x) => x.toFixed(1)).join(', ')} ms)`,
    );
    expect(result!.status).toBe('ok');
    expect(Math.abs(result!.timing.globalLagSec! - 0.1)).toBeLessThan(0.03);
    expect(runs[1]!).toBeLessThan(5000);
  });
});
