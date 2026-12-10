import { describe, expect, it } from 'vitest';
import { MainPersonTracker, personProminence, selectMainPerson } from './select';
import { fakeDetection } from './test-helpers';

describe('main person selection', () => {
  const big = fakeDetection([0.35, 0.1, 0.3, 0.8]);
  const smallEdge = fakeDetection([0.0, 0.5, 0.1, 0.3]);
  const bigEdge = fakeDetection([0.0, 0.1, 0.3, 0.8]);

  it('returns -1 for nobody and 0 for one person', () => {
    expect(selectMainPerson([])).toBe(-1);
    expect(selectMainPerson([smallEdge])).toBe(0);
  });

  it('prefers the larger, more central person', () => {
    expect(selectMainPerson([smallEdge, big])).toBe(1);
    expect(personProminence(big)).toBeGreaterThan(personProminence(bigEdge));
    expect(selectMainPerson([bigEdge, big])).toBe(1);
  });

  it('penalises poorly visible people', () => {
    const ghost = fakeDetection([0.35, 0.1, 0.3, 0.8], 0.1);
    const clear = fakeDetection([0.33, 0.1, 0.3, 0.8], 0.95);
    expect(selectMainPerson([ghost, clear])).toBe(1);
  });

  it('keeps following the previous person unless someone is far more prominent', () => {
    const left = fakeDetection([0.1, 0.1, 0.3, 0.8]);
    const right = fakeDetection([0.55, 0.1, 0.3, 0.8]);
    // right is slightly more central → wins without history
    expect(selectMainPerson([left, right])).toBe(1);
    // with history on the left person, continuity keeps the left one
    expect(selectMainPerson([left, right], { previousBox: left.box })).toBe(0);
    // a tiny tracked person loses to a much more prominent newcomer
    const tiny = fakeDetection([0.02, 0.02, 0.05, 0.1]);
    expect(selectMainPerson([tiny, big], { previousBox: tiny.box })).toBe(1);
  });

  it('tracker remembers the last pick across frames and dropouts', () => {
    const tracker = new MainPersonTracker();
    const left = fakeDetection([0.1, 0.1, 0.3, 0.8]);
    const right = fakeDetection([0.55, 0.1, 0.3, 0.8]);
    expect(tracker.pick([left])).toBe(left);
    expect(tracker.pick([])).toBeNull();
    expect(tracker.pick([right, left])).toBe(left);
    tracker.reset();
    expect(tracker.pick([left, right])).toBe(right);
  });
});
