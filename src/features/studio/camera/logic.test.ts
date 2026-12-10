import { describe, expect, it } from 'vitest';
import type { SourceRecord } from '@/lib/types';
import { captureOffset, followerCommand, nextTakeNumber, nudgeOffset, PLAYING_DRIFT_SEC, resolveLayout, stopNeedsExplaining, takesFor } from './logic';

describe('resolveLayout', () => {
  it('puts the take beside the reference when there is room, under it on an upright phone', () => {
    expect(resolveLayout('auto', { wide: true, landscape: true })).toBe('side');
    expect(resolveLayout('auto', { wide: false, landscape: true })).toBe('side');
    expect(resolveLayout('auto', { wide: false, landscape: false })).toBe('stacked');
    expect(resolveLayout('pip', { wide: false, landscape: false })).toBe('pip');
    expect(resolveLayout('stacked', { wide: true, landscape: true })).toBe('stacked');
  });
});

describe('captureOffset', () => {
  it('is unknown until the reference advances', () => {
    expect(captureOffset(1000, { timeSec: 5, perfMs: 1000, rate: 1, advancing: false })).toBeNull();
    expect(captureOffset(1000, { timeSec: 5, perfMs: 1000, rate: 0, advancing: true })).toBeNull();
    expect(captureOffset(Number.NaN, { timeSec: 5, perfMs: 1000, rate: 1, advancing: true })).toBeNull();
  });

  it('reference already playing at the start: recordingTime = referenceTime + offset', () => {
    // Sampled 40 ms after the recorder started, reference at 12.04 s → it was at 12.0 at t=0.
    expect(captureOffset(1000, { timeSec: 12.04, perfMs: 1040, rate: 1, advancing: true })).toBeCloseTo(-12, 9);
  });

  it('reference starts after a count-in: exact at the first advancing sample', () => {
    // Recording began, a 2 s count-in ran, the reference started from 30 s.
    expect(captureOffset(1000, { timeSec: 30, perfMs: 3000, rate: 1, advancing: true })).toBeCloseTo(-28, 9);
    expect(captureOffset(1000, { timeSec: 30, perfMs: 3000, rate: 0.5, advancing: true })).toBeCloseTo(-28, 9);
  });

  it('a sample taken just before the start extrapolates forward', () => {
    expect(captureOffset(1000, { timeSec: 10, perfMs: 900, rate: 1, advancing: true })).toBeCloseTo(-10.1, 9);
  });
});

describe('followerCommand', () => {
  const follower = { currentTime: 2, paused: true, playbackRate: 1, durationSec: 10 };

  it('starts the take at the reference time plus offset, at the same rate', () => {
    const c = followerCommand({ timeSec: 14, playing: true, rate: 0.75 }, -12, follower);
    expect(c).toEqual({ target: 2, outOfRange: false, play: true, rate: 0.75, seekTo: 2 });
  });

  it('leaves small drift alone while playing and corrects large drift', () => {
    const playing = { ...follower, paused: false };
    expect(followerCommand({ timeSec: 14.1, playing: true, rate: 1 }, -12, playing)).toEqual({ target: expect.closeTo(2.1, 9), outOfRange: false });
    const far = followerCommand({ timeSec: 14 + PLAYING_DRIFT_SEC + 0.05, playing: true, rate: 1 }, -12, playing);
    expect(far.seekTo).toBeCloseTo(2.2, 9);
  });

  it('pauses with the reference and follows scrubbing frame-tight', () => {
    const playing = { ...follower, paused: false };
    const c = followerCommand({ timeSec: 15, playing: false, rate: 1 }, -12, playing);
    expect(c).toEqual({ target: 3, outOfRange: false, pause: true, seekTo: 3 });
    expect(followerCommand({ timeSec: 14.01, playing: false, rate: 1 }, -12, follower)).toEqual({ target: expect.closeTo(2.01, 9), outOfRange: false });
  });

  it('holds at the edge where the take has no footage', () => {
    const before = followerCommand({ timeSec: 5, playing: true, rate: 1 }, -12, { ...follower, paused: false });
    expect(before).toMatchObject({ outOfRange: true, pause: true, seekTo: 0 });
    const after = followerCommand({ timeSec: 40, playing: true, rate: 1 }, -12, { ...follower, currentTime: 10 });
    expect(after).toEqual({ target: 28, outOfRange: true });
  });

  it('treats an unknown duration (MediaRecorder WebM) as open-ended', () => {
    expect(followerCommand({ timeSec: 100, playing: false, rate: 1 }, 0, { ...follower, currentTime: 100, durationSec: Number.POSITIVE_INFINITY }).outOfRange).toBe(false);
  });
});

const source = (patch: Partial<SourceRecord>): SourceRecord => ({
  id: 'x',
  projectId: 'p',
  kind: 'local',
  role: 'reference',
  title: 't',
  createdAt: 0,
  updatedAt: 0,
  ...patch,
});

describe('takes', () => {
  const list = [
    source({ id: 'ref' }),
    source({ id: 'a', kind: 'recording', role: 'practice', referenceSourceId: 'ref', createdAt: 1 }),
    source({ id: 'b', kind: 'recording', role: 'practice', referenceSourceId: 'other', createdAt: 3 }),
    source({ id: 'c', kind: 'recording', role: 'practice', referenceSourceId: 'ref', createdAt: 2 }),
    source({ id: 'd', kind: 'recording', role: 'practice', createdAt: 4, deletedAt: 5 }),
  ];
  it('lists this reference’s takes first, newest first, without tombstones', () => {
    expect(takesFor(list, 'ref').map((s) => s.id)).toEqual(['c', 'a', 'b']);
  });
  it('numbers the next take', () => {
    expect(nextTakeNumber(list)).toBe(4);
    expect(nextTakeNumber([])).toBe(1);
  });
});

describe('small helpers', () => {
  it('nudges offsets in milliseconds and clamps', () => {
    expect(nudgeOffset(-12, 0.1)).toBe(-11.9);
    expect(nudgeOffset(-12, -1 / 30)).toBe(-12.033);
    expect(nudgeOffset(3599.99, 1)).toBe(3600);
  });
  it('explains every automatic stop', () => {
    expect(stopNeedsExplaining('user')).toBe(false);
    for (const reason of ['max-duration', 'max-bytes', 'backgrounded', 'device-lost', 'recorder-error', 'interrupted'] as const) {
      expect(stopNeedsExplaining(reason)).toBe(true);
    }
  });
});
