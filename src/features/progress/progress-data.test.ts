import { describe, expect, it } from 'vitest';
import { practiceTotals } from '@/engines/practice/insights';
import type { PracticeSession, Project, Section } from '@/lib/types';
import { chartScale, firstSessionAt, labelledDays, projectRows, rateDistribution, recentSessions, summarizeDays } from './progress-data';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function session(id: string, extra: Partial<PracticeSession> = {}): PracticeSession {
  return {
    id,
    projectId: 'p1',
    sourceId: 's1',
    startedAt: 0,
    endedAt: 0,
    activeSec: 0,
    mode: 'watch',
    loopsCompleted: 0,
    rateSeconds: {},
    sections: {},
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

function project(id: string, extra: Partial<Project> = {}): Project {
  return { id, title: id, tags: [], status: 'learning', favorite: false, notes: '', createdAt: 0, updatedAt: 0, ...extra };
}

function section(id: string, projectId: string, startSec: number, extra: Partial<Section> = {}): Section {
  return {
    id,
    projectId,
    sourceId: 's1',
    name: id,
    kind: 'custom',
    startSec,
    endSec: startSec + 8,
    color: 'lime',
    origin: 'manual',
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

describe('rateDistribution', () => {
  it('is empty when nothing was recorded', () => {
    const result = rateDistribution([session('a'), session('b', { rateSeconds: {} })]);
    expect(result).toEqual({ totalSec: 0, buckets: [], belowSec: 0, fullSec: 0, aboveSec: 0 });
  });

  it('merges keys written with different precision and orders buckets slow to fast', () => {
    const result = rateDistribution([
      // The tracker writes rateKey(): "0.9", "1".
      session('a', { rateSeconds: { '0.9': 30, '1': 60 } }),
      // Imported or older data may carry fixed-precision keys.
      session('b', { rateSeconds: { '0.90': 30, '1.00': 20, '0.5': 40, '1.25': 20 } }),
    ]);
    expect(result.totalSec).toBe(200);
    expect(result.buckets.map((b) => [b.rate, b.seconds])).toEqual([
      [0.5, 40],
      [0.9, 60],
      [1, 80],
      [1.25, 20],
    ]);
    expect(result.buckets.map((b) => b.share)).toEqual([0.2, 0.3, 0.4, 0.1]);
    expect(result.belowSec).toBe(100);
    expect(result.fullSec).toBe(80);
    expect(result.aboveSec).toBe(20);
  });

  it('ignores keys and values that are not measurements', () => {
    const result = rateDistribution([
      session('a', { rateSeconds: { abc: 10, '0': 10, '-1': 10, '0.75': -5, '0.8': Number.NaN, '0.6': 12 } }),
    ]);
    expect(result.totalSec).toBe(12);
    expect(result.buckets).toEqual([{ rate: 0.6, seconds: 12, share: 1 }]);
  });
});

describe('summarizeDays', () => {
  const daily = [
    { dayStart: 0, seconds: 0 },
    { dayStart: DAY, seconds: 600 },
    { dayStart: 2 * DAY, seconds: 1800 },
    { dayStart: 3 * DAY, seconds: 1200 },
  ];

  it('counts active days, total and peak', () => {
    expect(summarizeDays(daily, 0)).toEqual({ totalSec: 3600, activeDays: 3, goalDays: null, maxSec: 1800 });
  });

  it('counts days at or above the daily goal only when a goal is set', () => {
    expect(summarizeDays(daily, 20).goalDays).toBe(2);
    expect(summarizeDays(daily, 30).goalDays).toBe(1);
    expect(summarizeDays(daily, 31).goalDays).toBe(0);
  });

  it('works on the window practiceTotals produces', () => {
    const now = new Date(2026, 11, 9, 18, 0).getTime();
    const sessions = [
      session('a', { startedAt: now - 1 * HOUR, activeSec: 300 }),
      session('b', { startedAt: now - 2 * HOUR, activeSec: 120 }),
      session('c', { startedAt: now - 3 * DAY, activeSec: 900 }),
      session('d', { startedAt: now - 20 * DAY, activeSec: 5000 }),
    ];
    const { daily } = practiceTotals(sessions, now, 14);
    expect(daily).toHaveLength(14);
    expect(daily[13]!.seconds).toBe(420);
    expect(summarizeDays(daily, 0)).toEqual({ totalSec: 1320, activeDays: 2, goalDays: null, maxSec: 900 });
    expect(summarizeDays(practiceTotals(sessions, now, 30).daily, 0).totalSec).toBe(6320);
  });
});

describe('chartScale', () => {
  it('uses clean minute steps and at most four intervals', () => {
    expect(chartScale(1800, 0)).toEqual({ top: 1800, ticks: [0, 600, 1200, 1800] });
    // 21 min: 5-minute steps would need five intervals, so 10-minute steps.
    expect(chartScale(1260, 0)).toEqual({ top: 1800, ticks: [0, 600, 1200, 1800] });
    const scale = chartScale(1260, 0);
    expect(scale.ticks.length - 1).toBeLessThanOrEqual(4);
    expect(scale.top).toBeGreaterThanOrEqual(1260);
    expect(scale.ticks.every((tick) => tick % 60 === 0)).toBe(true);
  });

  it('makes room for the goal line', () => {
    const scale = chartScale(300, 3600);
    expect(scale.top).toBeGreaterThanOrEqual(3600);
    expect(scale.ticks.at(-1)).toBe(scale.top);
  });

  it('never collapses to zero', () => {
    expect(chartScale(0, 0)).toEqual({ top: 60, ticks: [0, 60] });
    expect(chartScale(5, 0).top).toBe(60);
  });

  it('switches to hour steps for long days', () => {
    expect(chartScale(3 * 3600 + 60, 0)).toEqual({ top: 4 * 3600, ticks: [0, 3600, 7200, 10800, 14400] });
  });
});

describe('labelledDays', () => {
  it('always labels today and counts back evenly', () => {
    expect(labelledDays(5, 2)).toEqual([true, false, true, false, true]);
    expect(labelledDays(4, 2)).toEqual([false, true, false, true]);
    expect(labelledDays(30, 7).flatMap((on, i) => (on ? [i] : []))).toEqual([1, 8, 15, 22, 29]);
    expect(labelledDays(3, 1)).toEqual([true, true, true]);
  });
});

describe('projectRows', () => {
  const projects = [project('p1', { title: 'One' }), project('p2', { title: 'Two' }), project('p3', { title: 'Never practised' })];
  const sections = [
    section('b', 'p1', 8, { completed: true }),
    section('a', 'p1', 0, { selfConfidence: 2 }),
    section('c', 'p1', 16),
    section('z', 'p2', 0),
  ];
  const sessions = [
    session('s1', {
      projectId: 'p1',
      startedAt: 1 * DAY,
      endedAt: 1 * DAY + 600_000,
      activeSec: 500,
      loopsCompleted: 6,
      sections: { a: { loops: 4, activeSec: 200, maxRate: 0.5 }, b: { loops: 2, activeSec: 100, maxRate: 0.75 } },
    }),
    session('s2', {
      projectId: 'p1',
      startedAt: 2 * DAY,
      endedAt: 2 * DAY + 600_000,
      activeSec: 400,
      loopsCompleted: 5,
      sections: { a: { loops: 5, activeSec: 300, maxRate: 0.9 } },
    }),
    session('s3', { projectId: 'p2', startedAt: 3 * DAY, endedAt: 3 * DAY + 60_000, activeSec: 60, loopsCompleted: 1 }),
    // A session whose project has been removed: no row, never a crash.
    session('s4', { projectId: 'gone', startedAt: 4 * DAY, endedAt: 4 * DAY + 60_000, activeSec: 60 }),
  ];

  it('lists practised projects, most recent first, with their numbers', () => {
    const { rows, unpracticedCount } = projectRows(projects, sections, sessions);
    expect(rows.map((row) => row.project.id)).toEqual(['p2', 'p1']);
    expect(unpracticedCount).toBe(1);
    const p1 = rows[1]!;
    expect(p1.practice).toMatchObject({ totalSec: 900, sessionCount: 2, loops: 11, lastPracticedAt: 2 * DAY + 600_000 });
    expect(p1.progress).toEqual({ sectionCount: 3, completedCount: 1, ratio: 1 / 3 });
  });

  it('orders sections on the timeline and attaches history and improvement', () => {
    const p1 = projectRows(projects, sections, sessions).rows[1]!;
    expect(p1.sections.map((row) => row.section.id)).toEqual(['a', 'b', 'c']);
    const [a, b, c] = p1.sections;
    expect(a!.history).toMatchObject({ loops: 9, activeSec: 500, maxRate: 0.9, firstMaxRate: 0.5, sessions: 2 });
    expect(a!.improvement).toMatchObject({ fromRate: 0.5, toRate: 0.9, sessions: 2 });
    // One session only: no "improvement" is claimed.
    expect(b!.history).toMatchObject({ loops: 2, sessions: 1 });
    expect(b!.improvement).toBeUndefined();
    expect(c!.history).toBeUndefined();
  });
});

describe('session ordering', () => {
  it('sorts newest first and finds the first session', () => {
    const list = [session('a', { startedAt: 5 }), session('b', { startedAt: 9 }), session('c', { startedAt: 1 })];
    expect(recentSessions(list).map((s) => s.id)).toEqual(['b', 'a', 'c']);
    expect(firstSessionAt(list)).toBe(1);
    expect(firstSessionAt([])).toBeNull();
  });
});
