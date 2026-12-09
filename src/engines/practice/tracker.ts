import type { PracticeMode, PracticeSession, Section, SectionPracticeStat } from '@/lib/types';
import { newId } from '@/lib/util';

/**
 * Turns what the transport actually did into a practice record.
 * Only measured facts go in: seconds the reference really played, passes that really
 * completed, the rates really used. Nothing is estimated or rounded up.
 */

export interface TrackerClock {
  now(): number;
}

export class PracticeTracker {
  private session: PracticeSession;
  private dirty = false;

  constructor(
    projectId: string,
    sourceId: string,
    private readonly clock: TrackerClock = { now: () => Date.now() },
  ) {
    const stamp = clock.now();
    this.session = {
      id: newId(),
      projectId,
      sourceId,
      startedAt: stamp,
      endedAt: stamp,
      activeSec: 0,
      mode: 'watch',
      loopsCompleted: 0,
      rateSeconds: {},
      sections: {},
      createdAt: stamp,
      updatedAt: stamp,
    };
  }

  setMode(mode: PracticeMode): void {
    if (this.session.mode === mode) return;
    // The session keeps the most "active" mode used; watching never overrides practising.
    if (this.session.activeSec < 1 || mode !== 'watch') {
      this.session.mode = mode;
      this.dirty = this.session.activeSec > 0;
    }
  }

  /**
   * Call once per frame with the wall-clock delta. `activeSectionId` is the section
   * being practised right now (the looped one, or the one under the playhead).
   */
  onFrame(wallDeltaSec: number, playing: boolean, rate: number, activeSectionId: string | null): void {
    if (!playing || !(wallDeltaSec > 0)) return;
    // A tab that slept reports one huge delta; that was not practice.
    const delta = Math.min(wallDeltaSec, 0.5);
    this.session.activeSec += delta;
    const key = rateKey(rate);
    this.session.rateSeconds[key] = (this.session.rateSeconds[key] ?? 0) + delta;
    if (activeSectionId) {
      const stat = this.sectionStat(activeSectionId);
      stat.activeSec += delta;
      if (rate > stat.maxRate) stat.maxRate = rate;
    }
    this.session.endedAt = this.clock.now();
    this.dirty = true;
  }

  onPass(rate: number, sectionIds: readonly string[]): void {
    this.session.loopsCompleted += 1;
    for (const id of sectionIds) {
      const stat = this.sectionStat(id);
      stat.loops += 1;
      if (rate > stat.maxRate) stat.maxRate = rate;
    }
    this.session.endedAt = this.clock.now();
    this.dirty = true;
  }

  private sectionStat(id: string): SectionPracticeStat {
    return (this.session.sections[id] ??= { loops: 0, activeSec: 0, maxRate: 0 });
  }

  setReflection(selfConfidence: PracticeSession['selfConfidence'], note: string | undefined): void {
    this.session.selfConfidence = selfConfidence;
    this.session.note = note?.trim() || undefined;
    this.dirty = true;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  /** A copy safe to persist. Clears the dirty flag. */
  snapshot(): PracticeSession {
    this.dirty = false;
    const rateSeconds: Record<string, number> = {};
    for (const [key, value] of Object.entries(this.session.rateSeconds)) rateSeconds[key] = round1(value);
    const sections: Record<string, SectionPracticeStat> = {};
    for (const [key, value] of Object.entries(this.session.sections)) {
      sections[key] = { loops: value.loops, activeSec: round1(value.activeSec), maxRate: value.maxRate };
    }
    return {
      ...this.session,
      activeSec: round1(this.session.activeSec),
      endedAt: Math.max(this.session.endedAt, this.session.startedAt),
      rateSeconds,
      sections,
    };
  }

  get activeSec(): number {
    return this.session.activeSec;
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function rateKey(rate: number): string {
  return (Math.round(rate * 100) / 100).toString();
}

/** The section a moment belongs to: the looped range if it matches one, else the one under the playhead. */
export function activeSection(
  sections: readonly Section[],
  timeSec: number,
  loop: { startSec: number; endSec: number } | null,
): Section | null {
  if (loop) {
    let best: Section | null = null;
    let bestOverlap = 0;
    for (const section of sections) {
      const overlap = Math.min(loop.endSec, section.endSec) - Math.max(loop.startSec, section.startSec);
      if (overlap > bestOverlap) {
        best = section;
        bestOverlap = overlap;
      }
    }
    // The loop has to cover most of a section to count as practising it.
    if (best && bestOverlap >= (best.endSec - best.startSec) * 0.6) return best;
  }
  for (const section of sections) {
    if (timeSec >= section.startSec && timeSec < section.endSec) return section;
  }
  return null;
}

/** Sections fully (≥ 90 %) covered by a loop — credited with a pass when the loop completes. */
export function sectionsCoveredBy(sections: readonly Section[], loop: { startSec: number; endSec: number }): Section[] {
  return sections.filter((section) => {
    const length = section.endSec - section.startSec;
    if (length <= 0) return false;
    const overlap = Math.min(loop.endSec, section.endSec) - Math.max(loop.startSec, section.startSec);
    return overlap >= length * 0.9;
  });
}
