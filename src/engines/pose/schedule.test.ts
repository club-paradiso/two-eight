import { describe, expect, it } from 'vitest';
import { samplingSchedule } from './schedule';

describe('samplingSchedule', () => {
  it('visits start + i/fps within [start, end)', () => {
    expect(samplingSchedule({ startSec: 1, endSec: 2, fps: 4, durationSec: 10 })).toEqual([1, 1.25, 1.5, 1.75]);
  });

  it('covers a 6 s clip at 15 fps with 90 samples and no drift', () => {
    const t = samplingSchedule({ fps: 15, durationSec: 6 });
    expect(t.length).toBe(90);
    expect(t[89]).toBeCloseTo(89 / 15, 6); // rounded to µs
  });

  it('clamps to the duration and keeps the last sample just before the end', () => {
    const t = samplingSchedule({ startSec: 9, endSec: 20, fps: 2, durationSec: 10 });
    expect(t).toEqual([9, 9.5]);
    const tight = samplingSchedule({ startSec: 0, fps: 1, durationSec: 1.002 });
    expect(tight).toEqual([0, 1]);
    expect(samplingSchedule({ startSec: 0.9995, fps: 30, durationSec: 1 })).toEqual([]);
  });

  it('short range still yields its start; empty/invalid ranges yield nothing', () => {
    expect(samplingSchedule({ startSec: 2, endSec: 2.01, fps: 10, durationSec: 5 })).toEqual([2]);
    expect(samplingSchedule({ startSec: 3, endSec: 2, fps: 10, durationSec: 5 })).toEqual([]);
    expect(samplingSchedule({ fps: 10, durationSec: Infinity })).toEqual([]);
    expect(samplingSchedule({ startSec: -5, endSec: 0.3, fps: 10, durationSec: 5 })).toEqual([0, 0.1, 0.2]);
  });

  it('throws on a bad rate or an absurd frame count', () => {
    expect(() => samplingSchedule({ fps: 0, durationSec: 5 })).toThrow(RangeError);
    expect(() => samplingSchedule({ fps: 30, durationSec: 1e6, maxFrames: 1000 })).toThrow(RangeError);
  });
});
