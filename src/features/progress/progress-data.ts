import {
  improvedSections,
  practiceByProject,
  projectProgress,
  sectionHistories,
  type PracticeTotals,
  type ProjectPractice,
  type ProjectProgress,
  type SectionHistory,
  type SectionImprovement,
} from '@/engines/practice/insights';
import type { PracticeSession, Project, Section } from '@/lib/types';

/**
 * Pure aggregations for the Progress screen. Everything here is derived from stored
 * sessions and the user's own section ratings; nothing is estimated or filled in.
 */

/* ------------------------------------------------------------------ */
/* Playback speed                                                      */
/* ------------------------------------------------------------------ */

export interface RateBucket {
  /** Playback rate, rounded to 0.01 (the precision the tracker stores). */
  rate: number;
  seconds: number;
  /** 0..1 of all recorded seconds. */
  share: number;
}

export interface RateDistribution {
  /** Sum of every recorded rate second. 0 = no speed data at all. */
  totalSec: number;
  /** Ordered slow → fast; only rates with recorded time. */
  buckets: RateBucket[];
  belowSec: number;
  fullSec: number;
  aboveSec: number;
}

/** Rates this close to 1 count as full speed (the tracker rounds rates to 0.01). */
const FULL_SPEED_TOLERANCE = 0.005;

/**
 * How the recorded practice time splits across playback rates.
 * Keys are parsed as numbers, so "0.9" (tracker) and "0.90" (older/imported data) land in one bucket.
 * Keys that are not a positive number, and non-positive durations, are ignored rather than guessed at.
 */
export function rateDistribution(sessions: readonly PracticeSession[]): RateDistribution {
  const perRate = new Map<number, number>();
  for (const session of sessions) {
    for (const [key, seconds] of Object.entries(session.rateSeconds ?? {})) {
      const rate = Number(key);
      if (!Number.isFinite(rate) || rate <= 0) continue;
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) continue;
      const rounded = Math.round(rate * 100) / 100;
      perRate.set(rounded, (perRate.get(rounded) ?? 0) + seconds);
    }
  }
  let totalSec = 0;
  let belowSec = 0;
  let fullSec = 0;
  let aboveSec = 0;
  for (const [rate, seconds] of perRate) {
    totalSec += seconds;
    if (Math.abs(rate - 1) <= FULL_SPEED_TOLERANCE) fullSec += seconds;
    else if (rate < 1) belowSec += seconds;
    else aboveSec += seconds;
  }
  const buckets = Array.from(perRate, ([rate, seconds]) => ({ rate, seconds, share: totalSec > 0 ? seconds / totalSec : 0 })).sort(
    (a, b) => a.rate - b.rate,
  );
  return { totalSec, buckets, belowSec, fullSec, aboveSec };
}

/* ------------------------------------------------------------------ */
/* Practice per day                                                    */
/* ------------------------------------------------------------------ */

export interface DaysSummary {
  totalSec: number;
  /** Days in the window with any recorded practice. */
  activeDays: number;
  /** Days that reached the daily goal; null when no goal is set. */
  goalDays: number | null;
  maxSec: number;
}

export function summarizeDays(daily: PracticeTotals['daily'], dailyGoalMin: number): DaysSummary {
  const goalSec = dailyGoalMin > 0 ? dailyGoalMin * 60 : 0;
  let totalSec = 0;
  let activeDays = 0;
  let goalDays = 0;
  let maxSec = 0;
  for (const day of daily) {
    totalSec += day.seconds;
    if (day.seconds > 0) activeDays += 1;
    if (goalSec > 0 && day.seconds >= goalSec) goalDays += 1;
    maxSec = Math.max(maxSec, day.seconds);
  }
  return { totalSec, activeDays, goalDays: goalSec > 0 ? goalDays : null, maxSec };
}

/** Clean tick steps, in minutes. Steps that would need "1 h 30 min" style labels are left out. */
const TICK_STEPS_MIN = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440];

export interface ChartScale {
  /** Seconds at the top of the plot. */
  top: number;
  /** Seconds, starting at 0, evenly spaced up to `top`. */
  ticks: number[];
}

/**
 * Y scale for the per-day chart: the smallest clean step that fits the tallest bar and the
 * goal line in at most `maxIntervals` intervals. Never shorter than one minute.
 */
export function chartScale(maxSec: number, goalSec: number, maxIntervals = 4): ChartScale {
  const peak = Math.max(maxSec, goalSec, 60);
  for (const stepMin of TICK_STEPS_MIN) {
    const step = stepMin * 60;
    const intervals = Math.ceil(peak / step);
    if (intervals <= maxIntervals) return { top: intervals * step, ticks: Array.from({ length: intervals + 1 }, (_, i) => i * step) };
  }
  const step = Math.ceil(peak / maxIntervals / 86_400) * 86_400;
  const intervals = Math.ceil(peak / step);
  return { top: intervals * step, ticks: Array.from({ length: intervals + 1 }, (_, i) => i * step) };
}

/**
 * Which day columns carry an x-axis label. Counted back from today (the last column), so today
 * is always labelled and the spacing stays even. `every` = 1 labels every day.
 */
export function labelledDays(count: number, every: number): boolean[] {
  return Array.from({ length: count }, (_, i) => (count - 1 - i) % Math.max(1, every) === 0);
}

/* ------------------------------------------------------------------ */
/* Projects and sections                                               */
/* ------------------------------------------------------------------ */

export interface SectionRow {
  section: Section;
  /** Undefined = never practised. */
  history?: SectionHistory;
  /** Present when the top practised speed rose across sessions. */
  improvement?: SectionImprovement;
}

export interface ProjectRow {
  project: Project;
  practice: ProjectPractice;
  progress: ProjectProgress;
  sections: SectionRow[];
}

export interface ProjectRows {
  /** Projects with at least one session, most recently practised first. */
  rows: ProjectRow[];
  /** Projects in the library that have no session yet. */
  unpracticedCount: number;
}

export function projectRows(
  projects: readonly Project[],
  sections: readonly Section[],
  sessions: readonly PracticeSession[],
): ProjectRows {
  const history = sectionHistories(sessions);
  const improvement = new Map(improvedSections(sections, sessions).map((item) => [item.sectionId, item] as const));
  const sectionsByProject = new Map<string, Section[]>();
  for (const section of sections) {
    const list = sectionsByProject.get(section.projectId);
    if (list) list.push(section);
    else sectionsByProject.set(section.projectId, [section]);
  }
  const projectById = new Map(projects.map((project) => [project.id, project] as const));
  const rows: ProjectRow[] = [];
  for (const practice of practiceByProject(sessions)) {
    // Sessions of a project that no longer exists are counted in the totals but have no row to live in.
    const project = projectById.get(practice.projectId);
    if (!project) continue;
    const own = [...(sectionsByProject.get(project.id) ?? [])].sort(
      (a, b) => a.startSec - b.startSec || a.endSec - b.endSec || a.name.localeCompare(b.name),
    );
    rows.push({
      project,
      practice,
      progress: projectProgress(own),
      sections: own.map((section) => ({ section, history: history.get(section.id), improvement: improvement.get(section.id) })),
    });
  }
  rows.sort((a, b) => b.practice.lastPracticedAt - a.practice.lastPracticedAt);
  return { rows, unpracticedCount: projects.length - rows.length };
}

/** Newest first. */
export function recentSessions(sessions: readonly PracticeSession[]): PracticeSession[] {
  return [...sessions].sort((a, b) => b.startedAt - a.startedAt);
}

/** Earliest recorded session start, or null when there is none. */
export function firstSessionAt(sessions: readonly PracticeSession[]): number | null {
  let first: number | null = null;
  for (const session of sessions) if (first === null || session.startedAt < first) first = session.startedAt;
  return first;
}
