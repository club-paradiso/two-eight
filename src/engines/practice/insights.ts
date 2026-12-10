import type { PracticeSession, Project, Section } from '@/lib/types';

/**
 * Learning insights, computed only from recorded sessions and the user's own
 * self-assessments. Every suggestion carries the evidence it was derived from,
 * and when there is not enough history the answer is an empty list — never a
 * plausible-looking placeholder.
 */

const DAY_MS = 86_400_000;

export function startOfLocalDay(timestamp: number): number {
  const d = new Date(timestamp);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Monday-based week start in local time. */
export function startOfLocalWeek(timestamp: number): number {
  const d = new Date(startOfLocalDay(timestamp));
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return d.getTime();
}

export interface PracticeTotals {
  totalSec: number;
  todaySec: number;
  weekSec: number;
  sessionCount: number;
  /** Consecutive local days with practice, ending today or yesterday. */
  streakDays: number;
  /** Seconds per local day for the last `days` days, oldest first. */
  daily: Array<{ dayStart: number; seconds: number }>;
}

export function practiceTotals(sessions: readonly PracticeSession[], nowMs: number, days = 14): PracticeTotals {
  const today = startOfLocalDay(nowMs);
  const week = startOfLocalWeek(nowMs);
  const perDay = new Map<number, number>();
  let totalSec = 0;
  let todaySec = 0;
  let weekSec = 0;
  for (const session of sessions) {
    totalSec += session.activeSec;
    const day = startOfLocalDay(session.startedAt);
    perDay.set(day, (perDay.get(day) ?? 0) + session.activeSec);
    if (day === today) todaySec += session.activeSec;
    if (session.startedAt >= week) weekSec += session.activeSec;
  }
  const daily: PracticeTotals['daily'] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const dayStart = d.getTime();
    daily.push({ dayStart, seconds: perDay.get(dayStart) ?? 0 });
  }
  // A streak survives until the end of the next day: practising yesterday but not yet today still counts.
  let streakDays = 0;
  const cursor = new Date(today);
  if (!perDay.has(cursor.getTime())) cursor.setDate(cursor.getDate() - 1);
  while ((perDay.get(cursor.getTime()) ?? 0) > 0) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { totalSec, todaySec, weekSec, sessionCount: sessions.length, streakDays, daily };
}

export interface ProjectPractice {
  projectId: string;
  totalSec: number;
  sessionCount: number;
  lastPracticedAt: number;
  loops: number;
}

export function practiceByProject(sessions: readonly PracticeSession[]): ProjectPractice[] {
  const map = new Map<string, ProjectPractice>();
  for (const session of sessions) {
    const entry = map.get(session.projectId) ?? {
      projectId: session.projectId,
      totalSec: 0,
      sessionCount: 0,
      lastPracticedAt: 0,
      loops: 0,
    };
    entry.totalSec += session.activeSec;
    entry.sessionCount += 1;
    entry.loops += session.loopsCompleted;
    entry.lastPracticedAt = Math.max(entry.lastPracticedAt, session.endedAt);
    map.set(session.projectId, entry);
  }
  return Array.from(map.values()).sort((a, b) => b.totalSec - a.totalSec);
}

export interface SectionHistory {
  sectionId: string;
  loops: number;
  activeSec: number;
  /** Highest rate at which this section was ever played. 0 = never practised. */
  maxRate: number;
  /** Highest rate in the first session that touched it. */
  firstMaxRate: number;
  lastPracticedAt: number;
  sessions: number;
}

export function sectionHistories(sessions: readonly PracticeSession[]): Map<string, SectionHistory> {
  const out = new Map<string, SectionHistory>();
  const ordered = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
  for (const session of ordered) {
    for (const [sectionId, stat] of Object.entries(session.sections)) {
      if (stat.activeSec <= 0 && stat.loops <= 0) continue;
      const entry = out.get(sectionId);
      if (!entry) {
        out.set(sectionId, {
          sectionId,
          loops: stat.loops,
          activeSec: stat.activeSec,
          maxRate: stat.maxRate,
          firstMaxRate: stat.maxRate,
          lastPracticedAt: session.endedAt,
          sessions: 1,
        });
      } else {
        entry.loops += stat.loops;
        entry.activeSec += stat.activeSec;
        entry.maxRate = Math.max(entry.maxRate, stat.maxRate);
        entry.lastPracticedAt = Math.max(entry.lastPracticedAt, session.endedAt);
        entry.sessions += 1;
      }
    }
  }
  return out;
}

export type ReviewReason =
  /** The user rated their confidence 1–2. */
  | 'low-confidence'
  /** Practised before, but not for a while, and not marked done. */
  | 'not-recent'
  /** Practised, but never at full speed. */
  | 'never-full-speed'
  /** A section exists but has no practice at all yet. */
  | 'not-started';

export interface ReviewSuggestion {
  projectId: string;
  sectionId: string;
  reason: ReviewReason;
  /** The numbers behind the suggestion, shown to the user. */
  evidence: { selfConfidence?: number; daysSince?: number; maxRate?: number; loops?: number };
  /** Ordering only. */
  priority: number;
}

export const FORGET_AFTER_DAYS = 5;

export function reviewSuggestions(
  projects: readonly Project[],
  sections: readonly Section[],
  sessions: readonly PracticeSession[],
  nowMs: number,
  limit = 6,
): ReviewSuggestion[] {
  const active = new Set(projects.filter((p) => p.status !== 'completed').map((p) => p.id));
  const history = sectionHistories(sessions);
  const practisedProjects = new Set(sessions.map((s) => s.projectId));
  const out: ReviewSuggestion[] = [];

  for (const section of sections) {
    if (!active.has(section.projectId) || section.completed) continue;
    const h = history.get(section.id);
    const daysSince = h ? Math.floor((nowMs - h.lastPracticedAt) / DAY_MS) : undefined;

    if (section.selfConfidence !== undefined && section.selfConfidence <= 2) {
      out.push({
        projectId: section.projectId,
        sectionId: section.id,
        reason: 'low-confidence',
        evidence: { selfConfidence: section.selfConfidence, daysSince, loops: h?.loops },
        priority: 100 - section.selfConfidence * 10 + Math.min(20, daysSince ?? 0),
      });
      continue;
    }
    if (h && daysSince !== undefined && daysSince >= FORGET_AFTER_DAYS) {
      out.push({
        projectId: section.projectId,
        sectionId: section.id,
        reason: 'not-recent',
        evidence: { daysSince, loops: h.loops, maxRate: h.maxRate },
        priority: 60 + Math.min(30, daysSince),
      });
      continue;
    }
    if (h && h.maxRate > 0 && h.maxRate < 0.99 && h.loops >= 3) {
      out.push({
        projectId: section.projectId,
        sectionId: section.id,
        reason: 'never-full-speed',
        evidence: { maxRate: h.maxRate, loops: h.loops },
        priority: 50 + h.loops,
      });
      continue;
    }
    // "Not started" is only meaningful inside a project the user has begun practising.
    if (!h && practisedProjects.has(section.projectId)) {
      out.push({
        projectId: section.projectId,
        sectionId: section.id,
        reason: 'not-started',
        evidence: {},
        priority: 30,
      });
    }
  }
  return out.sort((a, b) => b.priority - a.priority).slice(0, limit);
}

export interface SectionImprovement {
  sectionId: string;
  projectId: string;
  fromRate: number;
  toRate: number;
  sessions: number;
}

/** Sections whose top practised speed went up across at least two sessions. */
export function improvedSections(sections: readonly Section[], sessions: readonly PracticeSession[]): SectionImprovement[] {
  const history = sectionHistories(sessions);
  const out: SectionImprovement[] = [];
  for (const section of sections) {
    const h = history.get(section.id);
    if (!h || h.sessions < 2) continue;
    if (h.firstMaxRate > 0 && h.maxRate - h.firstMaxRate >= 0.1) {
      out.push({
        sectionId: section.id,
        projectId: section.projectId,
        fromRate: h.firstMaxRate,
        toRate: h.maxRate,
        sessions: h.sessions,
      });
    }
  }
  return out.sort((a, b) => b.toRate - b.fromRate - (a.toRate - a.fromRate));
}

export interface ProjectProgress {
  sectionCount: number;
  completedCount: number;
  /** 0..1, null when there are no sections to measure against. */
  ratio: number | null;
}

export function projectProgress(sections: readonly Section[]): ProjectProgress {
  const sectionCount = sections.length;
  const completedCount = sections.filter((s) => s.completed).length;
  return { sectionCount, completedCount, ratio: sectionCount > 0 ? completedCount / sectionCount : null };
}

export function goalProgress(doneSec: number, goalMin: number): { ratio: number; met: boolean } | null {
  if (goalMin <= 0) return null;
  const ratio = Math.min(1, doneSec / (goalMin * 60));
  return { ratio, met: doneSec >= goalMin * 60 };
}
