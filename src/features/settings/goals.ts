/**
 * Practice-goal arithmetic for the settings screen. The limits mirror `sanitizeSettings`
 * (daily 0–600 min, weekly 0–4200 min), so whatever the stepper produces is stored as is.
 */

export type GoalKind = 'daily' | 'weekly';

export interface GoalLimits {
  min: number;
  max: number;
  /** Stepper increment, minutes. */
  step: number;
}

export const GOAL_LIMITS: Record<GoalKind, GoalLimits> = {
  daily: { min: 0, max: 600, step: 5 },
  weekly: { min: 0, max: 4200, step: 30 },
};

/** One-tap choices. 0 = no goal. */
export const GOAL_PRESETS: Record<GoalKind, readonly number[]> = {
  daily: [0, 15, 30, 60],
  weekly: [0, 60, 120, 180, 300],
};

/** Whole minutes inside the stored range. Anything unparseable becomes "no goal". */
export function clampGoal(kind: GoalKind, minutes: number): number {
  const { min, max } = GOAL_LIMITS[kind];
  if (!Number.isFinite(minutes)) return min;
  return Math.min(max, Math.max(min, Math.round(minutes)));
}

/**
 * Next value for the − / + buttons. Off-grid values (typed by hand) snap to the
 * neighbouring multiple of the step, so 37 goes to 40 (+) or 35 (−), never 42 / 32.
 */
export function stepGoal(kind: GoalKind, current: number, direction: 1 | -1): number {
  const { step } = GOAL_LIMITS[kind];
  const value = clampGoal(kind, current);
  const next = direction > 0 ? Math.floor(value / step) * step + step : Math.ceil(value / step) * step - step;
  return clampGoal(kind, next);
}

/** Parses what was typed in the minutes field; empty text means "no goal". Returns null for garbage. */
export function parseGoalInput(kind: GoalKind, text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  return clampGoal(kind, Number(trimmed));
}

/** How a daily goal adds up over a week, in minutes (0 when there is no daily goal). */
export function weeklyFromDaily(dailyMin: number): number {
  return clampGoal('daily', dailyMin) * 7;
}
