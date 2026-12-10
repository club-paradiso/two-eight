import { countBlockRange, timeAtBeat, type GridLike } from '@/engines/counts/grid';
import type { Section } from '@/lib/types';

/**
 * Practice plans are plain data: an ordered list of "loop this range, at this speed,
 * this many times". Building them is pure and tested; the runner only walks the list.
 */

export interface PlanStep {
  id: string;
  /** What the step covers, for display: section ids in play order. */
  sectionIds: string[];
  /** Machine-readable label parts; the UI localises them. */
  label: { kind: 'sections'; names: string[] } | { kind: 'counts'; index: number; counts: number } | { kind: 'range' };
  startSec: number;
  endSec: number;
  rate: number;
  repeat: number;
}

export type PlanKind = 'progressive' | 'chain' | 'breakdown' | 'performance';

export interface PracticePlan {
  kind: PlanKind;
  steps: PlanStep[];
}

export interface SpeedStage {
  rate: number;
  repeat: number;
}

/** 0.5× ×3 → 0.75× ×3 → 0.9× ×2 → 1.0× ×3 */
export const DEFAULT_SPEED_LADDER: SpeedStage[] = [
  { rate: 0.5, repeat: 3 },
  { rate: 0.75, repeat: 3 },
  { rate: 0.9, repeat: 2 },
  { rate: 1, repeat: 3 },
];

/**
 * Snaps each requested rate to one the source can play and merges stages that
 * collapse onto the same rate (e.g. 0.9 → 1.0 on YouTube), summing their repeats.
 */
export function fitLadderToSource(ladder: readonly SpeedStage[], snap: (rate: number) => number): SpeedStage[] {
  const out: SpeedStage[] = [];
  for (const stage of ladder) {
    if (stage.repeat <= 0) continue;
    const rate = snap(stage.rate);
    const last = out[out.length - 1];
    if (last && Math.abs(last.rate - rate) < 1e-6) last.repeat += stage.repeat;
    else out.push({ rate, repeat: stage.repeat });
  }
  return out;
}

export function buildProgressivePlan(
  range: { startSec: number; endSec: number; sectionIds?: string[]; names?: string[] },
  ladder: readonly SpeedStage[] = DEFAULT_SPEED_LADDER,
): PracticePlan {
  const steps: PlanStep[] = ladder
    .filter((stage) => stage.repeat > 0)
    .map((stage, index) => ({
      id: `p${index}`,
      sectionIds: range.sectionIds ?? [],
      label: range.names && range.names.length > 0 ? { kind: 'sections', names: range.names } : { kind: 'range' },
      startSec: range.startSec,
      endSec: range.endSec,
      rate: stage.rate,
      repeat: stage.repeat,
    }));
  return { kind: 'progressive', steps };
}

/**
 * A run-through: the range once, at full speed (or the nearest speed the source plays), no looping.
 * It answers "can I dance it all the way through?" rather than drilling a part.
 */
export function buildPerformancePlan(
  range: { startSec: number; endSec: number; sectionIds?: string[]; names?: string[] },
  rate = 1,
): PracticePlan {
  if (!(range.endSec > range.startSec)) return { kind: 'performance', steps: [] };
  return {
    kind: 'performance',
    steps: [
      {
        id: 'run',
        sectionIds: range.sectionIds ?? [],
        label: range.names && range.names.length > 0 ? { kind: 'sections', names: range.names } : { kind: 'range' },
        startSec: range.startSec,
        endSec: range.endSec,
        rate,
        repeat: 1,
      },
    ],
  };
}

export interface ChainOptions {
  rate: number;
  /** Repeats for a newly introduced single section. */
  repeatNew: number;
  /** Repeats for a joined run (A+B, A+B+C …). */
  repeatJoined: number;
  /**
   * Sections the user already knows are not drilled on their own again;
   * they only appear inside the joined runs.
   */
  skipLearned: boolean;
  /**
   * Joined runs normally restart from the first section (A+B+C). With a window of N
   * only the last N sections are joined (B+C), which avoids replaying the whole
   * routine every time once it gets long. 0 = no limit.
   */
  joinWindow: number;
}

export const DEFAULT_CHAIN: ChainOptions = {
  rate: 1,
  repeatNew: 3,
  repeatJoined: 2,
  skipLearned: true,
  joinWindow: 0,
};

/**
 * A → B → A+B → C → A+B+C …
 * Sections are taken in timeline order. Only sections that touch (or nearly touch)
 * are joined into one loop; a gap larger than `maxGapSec` starts a new chain, because
 * looping across unrelated material would not be practising a transition.
 */
export function buildChainPlan(sections: readonly Section[], options: Partial<ChainOptions> = {}, maxGapSec = 1.5): PracticePlan {
  const opts = { ...DEFAULT_CHAIN, ...options };
  const ordered = [...sections].sort((a, b) => a.startSec - b.startSec);
  const steps: PlanStep[] = [];
  let chain: Section[] = [];
  let n = 0;

  for (const section of ordered) {
    const previous = chain[chain.length - 1];
    if (previous && section.startSec - previous.endSec > maxGapSec) chain = [];

    const learned = section.completed === true;
    if (!(opts.skipLearned && learned)) {
      steps.push({
        id: `c${n++}`,
        sectionIds: [section.id],
        label: { kind: 'sections', names: [section.name] },
        startSec: section.startSec,
        endSec: section.endSec,
        rate: section.defaultRate ?? opts.rate,
        repeat: opts.repeatNew,
      });
    }
    chain.push(section);
    if (chain.length >= 2) {
      const joined = opts.joinWindow > 0 ? chain.slice(-opts.joinWindow) : chain;
      // A run made only of already-learned sections teaches nothing new.
      const allLearned = opts.skipLearned && joined.every((s) => s.completed === true);
      if (joined.length >= 2 && !allLearned) {
        steps.push({
          id: `c${n++}`,
          sectionIds: joined.map((s) => s.id),
          label: { kind: 'sections', names: joined.map((s) => s.name) },
          startSec: joined[0]!.startSec,
          endSec: joined[joined.length - 1]!.endSec,
          rate: opts.rate,
          repeat: opts.repeatJoined,
        });
      }
    }
  }
  return { kind: 'chain', steps };
}

/**
 * Splits a range into consecutive blocks of 4 / 8 / 16 counts, aligned to the phrase.
 * Without a grid there are no counts to split by, so the caller must not offer this mode.
 */
export function buildBreakdownPlan(
  grid: GridLike,
  range: { startSec: number; endSec: number },
  countsPerChunk: number,
  options: { rate: number; repeat: number },
): PracticePlan {
  const steps: PlanStep[] = [];
  if (countsPerChunk <= 0 || range.endSec <= range.startSec) return { kind: 'breakdown', steps };
  let { startBeat } = countBlockRange(grid, range.startSec + 1e-6, countsPerChunk);
  for (let index = 0; index < 512; index += 1) {
    const startSec = timeAtBeat(grid, startBeat);
    const endSec = timeAtBeat(grid, startBeat + countsPerChunk);
    if (startSec >= range.endSec - 1e-6) break;
    // Skip a leading sliver smaller than half a count that only exists because of rounding.
    const clippedStart = Math.max(range.startSec, startSec);
    const clippedEnd = Math.min(range.endSec, endSec);
    if (clippedEnd - clippedStart > (endSec - startSec) / countsPerChunk / 2) {
      steps.push({
        id: `b${index}`,
        sectionIds: [],
        label: { kind: 'counts', index: steps.length, counts: countsPerChunk },
        startSec: clippedStart,
        endSec: clippedEnd,
        rate: options.rate,
        repeat: options.repeat,
      });
    }
    startBeat += countsPerChunk;
  }
  return { kind: 'breakdown', steps };
}

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/* ------------------------------------------------------------------ */

export interface PlanProgress {
  stepIndex: number;
  /** Passes completed within the current step. */
  passesDone: number;
  finished: boolean;
}

export const PLAN_START: PlanProgress = { stepIndex: 0, passesDone: 0, finished: false };

/** A pass of the current step just completed. */
export function planOnPass(plan: PracticePlan, progress: PlanProgress): { progress: PlanProgress; advanced: boolean } {
  if (progress.finished) return { progress, advanced: false };
  const step = plan.steps[progress.stepIndex];
  if (!step) return { progress: { ...progress, finished: true }, advanced: false };
  const passesDone = progress.passesDone + 1;
  if (passesDone < step.repeat) return { progress: { ...progress, passesDone }, advanced: false };
  const next = progress.stepIndex + 1;
  if (next >= plan.steps.length) return { progress: { stepIndex: progress.stepIndex, passesDone, finished: true }, advanced: false };
  return { progress: { stepIndex: next, passesDone: 0, finished: false }, advanced: true };
}

export function planGoTo(plan: PracticePlan, stepIndex: number): PlanProgress {
  const clamped = Math.min(Math.max(0, stepIndex), Math.max(0, plan.steps.length - 1));
  return { stepIndex: clamped, passesDone: 0, finished: plan.steps.length === 0 };
}

export function planTotals(plan: PracticePlan): { passes: number; seconds: number } {
  let passes = 0;
  let seconds = 0;
  for (const step of plan.steps) {
    passes += step.repeat;
    seconds += ((step.endSec - step.startSec) / step.rate) * step.repeat;
  }
  return { passes, seconds };
}
