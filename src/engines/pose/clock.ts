/**
 * MediaPipe's VIDEO running mode requires strictly increasing timestamps per landmarker
 * instance and throws otherwise. Callers pass media times, which go backwards after a seek
 * or a loop, so every timestamp goes through this map first.
 *
 *  - Forward steps pass through (with a 1 ms minimum step, so duplicates still increase).
 *  - A backwards jump is a discontinuity: an offset is added so the result continues
 *    `discontinuityGapMs` after the last one. The gap is deliberately long: MediaPipe's
 *    landmark smoothing sees "a long time passed" and follows the new pose quickly instead
 *    of blending it with the pose from before the seek.
 */
export class MonotonicTimestamps {
  private offset = 0;
  private lastOut: number | null = null;
  private lastIn = -Infinity;
  private jumps = 0;

  constructor(
    private readonly discontinuityGapMs = 1000,
    private readonly minStepMs = 1,
  ) {}

  map(requestedMs: number): number {
    const requested = Number.isFinite(requestedMs) ? requestedMs : (this.lastIn === -Infinity ? 0 : this.lastIn);
    if (this.lastOut === null) {
      this.offset = requested < 0 ? -requested : 0;
      this.lastOut = requested + this.offset;
      this.lastIn = requested;
      return this.lastOut;
    }
    let out = requested + this.offset;
    if (requested < this.lastIn) {
      this.jumps += 1;
      const target = this.lastOut + this.discontinuityGapMs;
      this.offset += target - out;
      out = target;
    } else if (out < this.lastOut + this.minStepMs) {
      out = this.lastOut + this.minStepMs;
      this.offset = out - requested;
    }
    this.lastOut = out;
    this.lastIn = requested;
    return out;
  }

  /** Number of backwards jumps seen. */
  get discontinuities(): number {
    return this.jumps;
  }

  get last(): number | null {
    return this.lastOut;
  }
}
