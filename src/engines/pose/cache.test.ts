import { beforeEach, describe, expect, it } from 'vitest';
import { closeDatabaseForTests } from '@/engines/storage/db';
import { cachePoses, getCachedPoses } from './cache';
import { PoseSequenceBuilder } from './sequence';
import { fakeDetection } from './test-helpers';

function makeSeq(fps: number, seconds: number) {
  const b = new PoseSequenceBuilder();
  for (let i = 0; i < fps * seconds; i += 1) b.append(i / fps, i % 3 === 0 ? null : fakeDetection([0.3, 0.1, 0.3, 0.8]));
  return b.finalize({ aspect: 16 / 9, mirrored: true, model: 'pose_landmarker_lite', sampleFps: fps });
}

describe('pose cache (IndexedDB)', () => {
  beforeEach(async () => {
    await closeDatabaseForTests();
    indexedDB.deleteDatabase('two-eight');
  });

  it('round-trips typed arrays and slices sub-ranges', async () => {
    const seq = makeSeq(10, 6);
    const params = { model: 'lite' as const, sampleFps: 10, startSec: 0, endSec: 6 };
    expect(await getCachedPoses('src1', params)).toBeNull();
    await cachePoses('src1', 'proj1', params, seq);
    const back = await getCachedPoses('src1', params);
    expect(back).not.toBeNull();
    expect(back!.landmarks).toBeInstanceOf(Float32Array);
    expect(back!.detected).toBeInstanceOf(Uint8Array);
    expect(Array.from(back!.landmarks)).toEqual(Array.from(seq.landmarks));
    expect(back!.mirrored).toBe(true);
    const part = await getCachedPoses('src1', { ...params, startSec: 2, endSec: 3 });
    expect(part!.times.length).toBe(10);
    expect(part!.times[0]).toBeCloseTo(2);
    expect(await getCachedPoses('src1', { ...params, sampleFps: 12 })).toBeNull();
    expect(await getCachedPoses('src1', { ...params, model: 'full' })).toBeNull();
  });

  it('refuses to cache an invalid sequence', async () => {
    const seq = makeSeq(10, 1);
    await expect(cachePoses('s', 'p', { model: 'lite', sampleFps: 10, startSec: 0, endSec: 1 }, { ...seq, detected: new Uint8Array(1) })).rejects.toThrow(TypeError);
  });
});
