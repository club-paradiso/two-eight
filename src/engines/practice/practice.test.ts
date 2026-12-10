import { describe, expect, it } from 'vitest';
import { createGrid } from '@/engines/counts/grid';
import type { PracticeSession, Project, Section } from '@/lib/types';
import {
  goalProgress,
  improvedSections,
  practiceByProject,
  practiceTotals,
  projectProgress,
  reviewSuggestions,
  sectionHistories,
} from './insights';
import {
  DEFAULT_SPEED_LADDER,
  PLAN_START,
  buildBreakdownPlan,
  buildChainPlan,
  buildPerformancePlan,
  buildProgressivePlan,
  fitLadderToSource,
  planGoTo,
  planOnPass,
  planTotals,
} from './plans';
import { PracticeTracker, activeSection, sectionsCoveredBy } from './tracker';

const section = (id: string, startSec: number, endSec: number, extra: Partial<Section> = {}): Section => ({
  id,
  projectId: 'p1',
  sourceId: 's1',
  name: id.toUpperCase(),
  kind: 'custom',
  startSec,
  endSec,
  color: 'lime',
  origin: 'manual',
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});

describe('progressive speed plan', () => {
  it('uses the default ladder 0.5×3 → 0.75×3 → 0.9×2 → 1.0×3', () => {
    const plan = buildProgressivePlan({ startSec: 10, endSec: 18 });
    expect(plan.steps.map((s) => [s.rate, s.repeat])).toEqual([
      [0.5, 3],
      [0.75, 3],
      [0.9, 2],
      [1, 3],
    ]);
    expect(plan.steps.every((s) => s.startSec === 10 && s.endSec === 18)).toBe(true);
  });

  it('merges stages that collapse onto the same supported rate', () => {
    const youtube = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    const snap = (rate: number) => youtube.reduce((best, r) => (Math.abs(r - rate) < Math.abs(best - rate) ? r : best));
    expect(fitLadderToSource(DEFAULT_SPEED_LADDER, snap)).toEqual([
      { rate: 0.5, repeat: 3 },
      { rate: 0.75, repeat: 3 },
      { rate: 1, repeat: 5 },
    ]);
  });

  it('walks steps as passes complete', () => {
    const plan = buildProgressivePlan({ startSec: 0, endSec: 4 }, [
      { rate: 0.5, repeat: 2 },
      { rate: 1, repeat: 1 },
    ]);
    let state = PLAN_START;
    let result = planOnPass(plan, state);
    expect(result).toEqual({ progress: { stepIndex: 0, passesDone: 1, finished: false }, advanced: false });
    state = result.progress;
    result = planOnPass(plan, state);
    expect(result).toEqual({ progress: { stepIndex: 1, passesDone: 0, finished: false }, advanced: true });
    state = result.progress;
    result = planOnPass(plan, state);
    expect(result.progress.finished).toBe(true);
    expect(planOnPass(plan, result.progress).progress).toEqual(result.progress);
    expect(planTotals(plan)).toEqual({ passes: 3, seconds: 4 / 0.5 * 2 + 4 });
    expect(planGoTo(plan, 99).stepIndex).toBe(1);
  });
});

describe('chain practice plan', () => {
  const a = section('a', 0, 8);
  const b = section('b', 8, 16);
  const c = section('c', 16, 24);

  it('builds A → B → A+B → C → A+B+C', () => {
    const plan = buildChainPlan([c, a, b]);
    expect(plan.steps.map((s) => s.sectionIds.join('+'))).toEqual(['a', 'b', 'a+b', 'c', 'a+b+c']);
    expect(plan.steps[2]).toMatchObject({ startSec: 0, endSec: 16, repeat: 2 });
    expect(plan.steps[4]).toMatchObject({ startSec: 0, endSec: 24 });
  });

  it('does not drill learned sections on their own again', () => {
    const plan = buildChainPlan([{ ...a, completed: true }, { ...b, completed: true }, c]);
    expect(plan.steps.map((s) => s.sectionIds.join('+'))).toEqual(['c', 'a+b+c']);
  });

  it('can repeat everything when asked', () => {
    const plan = buildChainPlan([{ ...a, completed: true }, b], { skipLearned: false });
    expect(plan.steps.map((s) => s.sectionIds.join('+'))).toEqual(['a', 'b', 'a+b']);
  });

  it('limits how far back a joined run reaches', () => {
    const d = section('d', 24, 32);
    const plan = buildChainPlan([a, b, c, d], { joinWindow: 2 });
    expect(plan.steps.map((s) => s.sectionIds.join('+'))).toEqual(['a', 'b', 'a+b', 'c', 'b+c', 'd', 'c+d']);
  });

  it('never joins sections separated by unrelated material', () => {
    const far = section('z', 60, 68);
    const plan = buildChainPlan([a, b, far]);
    expect(plan.steps.map((s) => s.sectionIds.join('+'))).toEqual(['a', 'b', 'a+b', 'z']);
  });

  it('honours a per-section default rate', () => {
    const plan = buildChainPlan([{ ...a, defaultRate: 0.75 }]);
    expect(plan.steps[0]!.rate).toBe(0.75);
  });
});

describe('breakdown plan', () => {
  const grid = createGrid(120, 2); // beat = 0.5 s

  it('splits a range into phrase-aligned count blocks', () => {
    const plan = buildBreakdownPlan(grid, { startSec: 2, endSec: 10 }, 8, { rate: 0.75, repeat: 4 });
    expect(plan.steps.map((s) => [s.startSec, s.endSec])).toEqual([
      [2, 6],
      [6, 10],
    ]);
    const fours = buildBreakdownPlan(grid, { startSec: 2, endSec: 10 }, 4, { rate: 1, repeat: 2 });
    expect(fours.steps).toHaveLength(4);
    expect(fours.steps[1]).toMatchObject({ startSec: 4, endSec: 6, repeat: 2 });
  });

  it('clips to the range and drops slivers', () => {
    const plan = buildBreakdownPlan(grid, { startSec: 3, endSec: 9.9 }, 8, { rate: 1, repeat: 1 });
    expect(plan.steps[0]).toMatchObject({ startSec: 3, endSec: 6 });
    expect(plan.steps[1]).toMatchObject({ startSec: 6, endSec: 9.9 });
    const sliver = buildBreakdownPlan(grid, { startSec: 5.9, endSec: 10 }, 8, { rate: 1, repeat: 1 });
    expect(sliver.steps).toHaveLength(1);
    expect(sliver.steps[0]!.startSec).toBe(6);
  });

  it('is empty for an empty range', () => {
    expect(buildBreakdownPlan(grid, { startSec: 5, endSec: 5 }, 8, { rate: 1, repeat: 1 }).steps).toEqual([]);
  });
});

describe('performance plan', () => {
  it('is one pass of the whole range at the given speed, finished after that pass', () => {
    const plan = buildPerformancePlan({ startSec: 0, endSec: 180 }, 1);
    expect(plan).toEqual({
      kind: 'performance',
      steps: [{ id: 'run', sectionIds: [], label: { kind: 'range' }, startSec: 0, endSec: 180, rate: 1, repeat: 1 }],
    });
    expect(planTotals(plan)).toEqual({ passes: 1, seconds: 180 });
    expect(planOnPass(plan, PLAN_START).progress.finished).toBe(true);
  });

  it('names the section it covers and refuses an empty range', () => {
    expect(buildPerformancePlan({ startSec: 4, endSec: 20, sectionIds: ['s1'], names: ['Chorus'] }).steps[0]?.label).toEqual({
      kind: 'sections',
      names: ['Chorus'],
    });
    expect(buildPerformancePlan({ startSec: 5, endSec: 5 }).steps).toEqual([]);
  });
});

describe('practice tracker', () => {
  it('records only time actually played, by rate and section', () => {
    let clock = 1_000_000;
    const tracker = new PracticeTracker('p1', 's1', { now: () => clock });
    for (let i = 0; i < 120; i += 1) {
      clock += 16.7;
      tracker.onFrame(1 / 60, true, 0.5, 'a');
    }
    for (let i = 0; i < 60; i += 1) {
      clock += 16.7;
      tracker.onFrame(1 / 60, false, 0.5, 'a'); // paused
    }
    for (let i = 0; i < 60; i += 1) {
      clock += 16.7;
      tracker.onFrame(1 / 60, true, 1, null);
    }
    tracker.onPass(0.5, ['a']);
    const session = tracker.snapshot();
    expect(session.activeSec).toBeCloseTo(3, 1);
    expect(session.rateSeconds['0.5']).toBeCloseTo(2, 1);
    expect(session.rateSeconds['1']).toBeCloseTo(1, 1);
    expect(session.sections.a).toEqual({ loops: 1, activeSec: 2, maxRate: 0.5 });
    expect(session.loopsCompleted).toBe(1);
    expect(session.endedAt).toBeGreaterThan(session.startedAt);
    expect(session.activeSec).toBeLessThanOrEqual((session.endedAt - session.startedAt) / 1000 + 0.1);
  });

  it('does not count a sleeping tab as practice', () => {
    const tracker = new PracticeTracker('p1', 's1');
    tracker.onFrame(3600, true, 1, null);
    expect(tracker.activeSec).toBeLessThanOrEqual(0.5);
  });

  it('tracks dirtiness for periodic saves', () => {
    const tracker = new PracticeTracker('p1', 's1');
    expect(tracker.isDirty()).toBe(false);
    tracker.onFrame(0.1, true, 1, null);
    expect(tracker.isDirty()).toBe(true);
    tracker.snapshot();
    expect(tracker.isDirty()).toBe(false);
  });

  it('attributes a loop to the section it mostly covers', () => {
    const sections = [section('a', 0, 8), section('b', 8, 16)];
    expect(activeSection(sections, 9, { startSec: 0.5, endSec: 7.8 })?.id).toBe('a');
    expect(activeSection(sections, 9, null)?.id).toBe('b');
    expect(activeSection(sections, 30, null)).toBeNull();
    expect(sectionsCoveredBy(sections, { startSec: 0, endSec: 16 }).map((s) => s.id)).toEqual(['a', 'b']);
    expect(sectionsCoveredBy(sections, { startSec: 0, endSec: 12 }).map((s) => s.id)).toEqual(['a']);
  });
});

describe('insights', () => {
  const NOW = new Date(2026, 11, 9, 15, 0, 0).getTime();
  const DAY = 86_400_000;
  const project: Project = {
    id: 'p1',
    title: 'Song',
    tags: [],
    status: 'learning',
    favorite: false,
    notes: '',
    createdAt: 0,
    updatedAt: 0,
  };
  const session = (daysAgo: number, activeSec: number, sections: PracticeSession['sections'] = {}): PracticeSession => {
    const startedAt = NOW - daysAgo * DAY - 3_600_000;
    return {
      id: `s${daysAgo}-${activeSec}`,
      projectId: 'p1',
      sourceId: 's1',
      startedAt,
      endedAt: startedAt + activeSec * 1000 + 60_000,
      activeSec,
      mode: 'breakdown',
      loopsCompleted: 4,
      rateSeconds: { '1': activeSec },
      sections,
      createdAt: startedAt,
      updatedAt: startedAt,
    };
  };

  it('returns zeros and no suggestions without history', () => {
    const totals = practiceTotals([], NOW);
    expect(totals).toMatchObject({ totalSec: 0, todaySec: 0, weekSec: 0, sessionCount: 0, streakDays: 0 });
    expect(totals.daily).toHaveLength(14);
    expect(reviewSuggestions([project], [section('a', 0, 8)], [], NOW)).toEqual([]);
    expect(improvedSections([section('a', 0, 8)], [])).toEqual([]);
    expect(practiceByProject([])).toEqual([]);
  });

  it('sums today, this week and the streak', () => {
    const sessions = [session(0, 600), session(1, 300), session(2, 300), session(4, 900)];
    const totals = practiceTotals(sessions, NOW);
    expect(totals.totalSec).toBe(2100);
    expect(totals.todaySec).toBe(600);
    expect(totals.streakDays).toBe(3);
    expect(totals.daily[13]!.seconds).toBe(600);
    expect(totals.daily[12]!.seconds).toBe(300);
    expect(totals.weekSec).toBeGreaterThanOrEqual(600);
  });

  it('keeps a streak alive until the end of the next day', () => {
    expect(practiceTotals([session(1, 300), session(2, 300)], NOW).streakDays).toBe(2);
    expect(practiceTotals([session(2, 300)], NOW).streakDays).toBe(0);
  });

  it('suggests review with the evidence behind it', () => {
    const sections = [
      section('weak', 0, 8, { selfConfidence: 2 }),
      section('stale', 8, 16),
      section('slow', 16, 24),
      section('fresh', 24, 32),
      section('untouched', 32, 40),
      section('done', 40, 48, { completed: true, selfConfidence: 1 }),
    ];
    const sessions = [
      session(9, 300, { stale: { loops: 5, activeSec: 100, maxRate: 1 } }),
      session(1, 300, {
        slow: { loops: 6, activeSec: 120, maxRate: 0.75 },
        fresh: { loops: 6, activeSec: 120, maxRate: 1 },
      }),
    ];
    const suggestions = reviewSuggestions([project], sections, sessions, NOW);
    const byId = Object.fromEntries(suggestions.map((s) => [s.sectionId, s]));
    expect(byId.weak).toMatchObject({ reason: 'low-confidence', evidence: { selfConfidence: 2 } });
    expect(byId.stale).toMatchObject({ reason: 'not-recent' });
    expect(byId.stale!.evidence.daysSince).toBeGreaterThanOrEqual(8);
    expect(byId.slow).toMatchObject({ reason: 'never-full-speed', evidence: { maxRate: 0.75, loops: 6 } });
    expect(byId.untouched).toMatchObject({ reason: 'not-started' });
    expect(byId.fresh).toBeUndefined();
    expect(byId.done).toBeUndefined();
    expect(suggestions[0]!.sectionId).toBe('weak');
  });

  it('ignores completed projects', () => {
    const done = { ...project, status: 'completed' as const };
    expect(reviewSuggestions([done], [section('weak', 0, 8, { selfConfidence: 1 })], [], NOW)).toEqual([]);
  });

  it('reports speed improvements only across sessions', () => {
    const sections = [section('a', 0, 8), section('b', 8, 16)];
    const sessions = [
      session(3, 200, { a: { loops: 3, activeSec: 60, maxRate: 0.5 }, b: { loops: 3, activeSec: 60, maxRate: 1 } }),
      session(1, 200, { a: { loops: 3, activeSec: 60, maxRate: 0.9 }, b: { loops: 3, activeSec: 60, maxRate: 1 } }),
    ];
    expect(improvedSections(sections, sessions)).toEqual([
      { sectionId: 'a', projectId: 'p1', fromRate: 0.5, toRate: 0.9, sessions: 2 },
    ]);
    const history = sectionHistories(sessions).get('a')!;
    expect(history).toMatchObject({ loops: 6, activeSec: 120, maxRate: 0.9, firstMaxRate: 0.5, sessions: 2 });
  });

  it('measures project progress and goals without inventing a ratio', () => {
    expect(projectProgress([])).toEqual({ sectionCount: 0, completedCount: 0, ratio: null });
    expect(projectProgress([section('a', 0, 1, { completed: true }), section('b', 1, 2)]).ratio).toBe(0.5);
    expect(goalProgress(600, 0)).toBeNull();
    expect(goalProgress(600, 20)).toEqual({ ratio: 0.5, met: false });
    expect(goalProgress(1500, 20)).toEqual({ ratio: 1, met: true });
  });
});
