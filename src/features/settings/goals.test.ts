import { describe, expect, it } from 'vitest';
import { sanitizeSettings } from '@/engines/storage/backup';
import { GOAL_LIMITS, GOAL_PRESETS, clampGoal, parseGoalInput, stepGoal, weeklyFromDaily } from './goals';

describe('goal limits', () => {
  it('match what sanitizeSettings stores, so the UI never shows a value that gets changed on save', () => {
    const atMax = sanitizeSettings({ dailyGoalMin: 10_000, weeklyGoalMin: 100_000 });
    expect(atMax.dailyGoalMin).toBe(GOAL_LIMITS.daily.max);
    expect(atMax.weeklyGoalMin).toBe(GOAL_LIMITS.weekly.max);
    const atMin = sanitizeSettings({ dailyGoalMin: -5, weeklyGoalMin: -5 });
    expect(atMin.dailyGoalMin).toBe(GOAL_LIMITS.daily.min);
    expect(atMin.weeklyGoalMin).toBe(GOAL_LIMITS.weekly.min);
  });

  it('presets are inside the range and start with "no goal"', () => {
    for (const kind of ['daily', 'weekly'] as const) {
      expect(GOAL_PRESETS[kind][0]).toBe(0);
      for (const value of GOAL_PRESETS[kind]) expect(clampGoal(kind, value)).toBe(value);
    }
  });
});

describe('clampGoal', () => {
  it('rounds to whole minutes and clamps', () => {
    expect(clampGoal('daily', 29.6)).toBe(30);
    expect(clampGoal('daily', 601)).toBe(600);
    expect(clampGoal('weekly', -1)).toBe(0);
    expect(clampGoal('weekly', 4201)).toBe(4200);
  });

  it('treats non-numbers as no goal', () => {
    expect(clampGoal('daily', Number.NaN)).toBe(0);
    expect(clampGoal('daily', Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('stepGoal', () => {
  it('moves by one step on the grid', () => {
    expect(stepGoal('daily', 0, 1)).toBe(5);
    expect(stepGoal('daily', 30, 1)).toBe(35);
    expect(stepGoal('daily', 30, -1)).toBe(25);
    expect(stepGoal('weekly', 0, 1)).toBe(30);
    expect(stepGoal('weekly', 120, -1)).toBe(90);
  });

  it('snaps off-grid values to the neighbouring step', () => {
    expect(stepGoal('daily', 37, 1)).toBe(40);
    expect(stepGoal('daily', 37, -1)).toBe(35);
    expect(stepGoal('weekly', 100, 1)).toBe(120);
    expect(stepGoal('weekly', 100, -1)).toBe(90);
  });

  it('stops at the limits', () => {
    expect(stepGoal('daily', 0, -1)).toBe(0);
    expect(stepGoal('daily', 600, 1)).toBe(600);
    expect(stepGoal('daily', 598, 1)).toBe(600);
    expect(stepGoal('weekly', 4200, 1)).toBe(4200);
  });
});

describe('parseGoalInput', () => {
  it('accepts whole minutes and clamps them', () => {
    expect(parseGoalInput('daily', '45')).toBe(45);
    expect(parseGoalInput('daily', ' 45 ')).toBe(45);
    expect(parseGoalInput('daily', '900')).toBe(600);
  });

  it('reads an empty field as no goal', () => {
    expect(parseGoalInput('weekly', '')).toBe(0);
    expect(parseGoalInput('weekly', '   ')).toBe(0);
  });

  it('rejects anything that is not whole minutes', () => {
    for (const text of ['abc', '1.5', '-3', '1e3', '30분', '123456']) expect(parseGoalInput('daily', text)).toBeNull();
  });
});

describe('weeklyFromDaily', () => {
  it('multiplies a daily goal by seven', () => {
    expect(weeklyFromDaily(30)).toBe(210);
    expect(weeklyFromDaily(0)).toBe(0);
    expect(weeklyFromDaily(600)).toBe(GOAL_LIMITS.weekly.max);
  });
});
