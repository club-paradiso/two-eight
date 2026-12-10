/**
 * Main-person selection when the model returns several people.
 *
 * Rule (documented because the UI explains it as "we follow the dancer in the middle"):
 *
 *   prominence = sqrt(box area) × centrality × (0.5 + 0.5 × score)
 *     - box area: fraction of the frame covered by the person's visible landmarks (bigger = nearer / main);
 *     - centrality: 1 at the frame centre, falling linearly to 0.5 at a corner (distance measured
 *       in frame-height units, so wide frames are not biased);
 *     - score: mean visibility of the 12 major joints (a half-occluded bystander loses).
 *
 *   With temporal continuity (the person chosen on the previous frame, as `previousBox`):
 *   rank = prominence × (1 + continuityWeight × IoU(previousBox, box)), continuityWeight = 2.
 *   So the dancer we were following keeps the spot unless someone else is clearly (about 3×)
 *   more prominent, or the followed person left the frame (IoU 0).
 *
 * Ties go to the earlier index.
 */
import { boxCentre, boxIou } from './geometry';
import type { PoseBox, PoseDetection } from './types';

export interface MainPersonOptions {
  /** Box of the person selected on the previous frame, if any. */
  previousBox?: PoseBox | null;
  /** Frame width / height. Default 1. */
  aspect?: number;
  /** Weight of the overlap bonus with `previousBox`. Default 2. */
  continuityWeight?: number;
}

export function personProminence(detection: Pick<PoseDetection, 'box' | 'score'>, aspect = 1): number {
  const [, , w, h] = detection.box;
  const size = Math.sqrt(Math.max(0, w) * Math.max(0, h));
  const [cx, cy] = boxCentre(detection.box);
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const d = Math.hypot((cx - 0.5) * a, cy - 0.5);
  const maxD = Math.hypot(0.5 * a, 0.5);
  const centrality = 1 - 0.5 * Math.min(1, d / maxD);
  const confidence = 0.5 + 0.5 * Math.min(1, Math.max(0, detection.score));
  return size * centrality * confidence;
}

/** Index of the main person in `detections`, or -1 when there is none. */
export function selectMainPerson(detections: readonly Pick<PoseDetection, 'box' | 'score'>[], options: MainPersonOptions = {}): number {
  if (detections.length === 0) return -1;
  if (detections.length === 1) return 0;
  const weight = options.continuityWeight ?? 2;
  const previous = options.previousBox ?? null;
  let best = -1;
  let bestRank = -Infinity;
  detections.forEach((detection, index) => {
    const continuity = previous ? 1 + weight * boxIou(previous, detection.box) : 1;
    const rank = personProminence(detection, options.aspect ?? 1) * continuity;
    if (rank > bestRank) {
      bestRank = rank;
      best = index;
    }
  });
  return best;
}

/**
 * Stateful wrapper: remembers the last selected box so consecutive frames keep following
 * the same dancer. Call `reset()` after a seek or a scene cut.
 */
export class MainPersonTracker {
  private previous: PoseBox | null = null;

  constructor(private readonly options: Omit<MainPersonOptions, 'previousBox'> = {}) {}

  pick<T extends Pick<PoseDetection, 'box' | 'score'>>(detections: readonly T[]): T | null {
    const index = selectMainPerson(detections, { ...this.options, previousBox: this.previous });
    const chosen = index >= 0 ? (detections[index] ?? null) : null;
    // Keep the last known box through short dropouts so the same person is picked up again.
    if (chosen) this.previous = [...chosen.box] as PoseBox;
    return chosen;
  }

  reset(): void {
    this.previous = null;
  }
}
