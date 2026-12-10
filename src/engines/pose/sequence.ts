/**
 * Building and slicing `PoseSequence`s.
 *
 * The builder grows its own buffers while frames are appended and `finalize()` copies them
 * into exactly-sized typed arrays. That matters for storage: structured clone (IndexedDB,
 * postMessage) copies a view's WHOLE underlying ArrayBuffer, so an over-allocated view would
 * silently store the slack too.
 */
import { LANDMARK_COUNT, LM_STRIDE, WORLD_STRIDE, type PoseDetection, type PoseSequence } from './types';

const LM_FRAME = LANDMARK_COUNT * LM_STRIDE;
const WORLD_FRAME = LANDMARK_COUNT * WORLD_STRIDE;

export interface SequenceMeta {
  aspect: number;
  mirrored: boolean;
  model: string;
  sampleFps: number;
}

export class PoseSequenceBuilder {
  private times: Float32Array;
  private landmarks: Float32Array;
  private world: Float32Array;
  private detected: Uint8Array;
  private count = 0;
  private anyWorld = false;
  private lastTime = -Infinity;

  constructor(capacity = 64) {
    const cap = Math.max(1, Math.floor(capacity));
    this.times = new Float32Array(cap);
    this.landmarks = new Float32Array(cap * LM_FRAME);
    this.world = new Float32Array(cap * WORLD_FRAME);
    this.detected = new Uint8Array(cap);
  }

  get length(): number {
    return this.count;
  }

  get detectedCount(): number {
    let n = 0;
    for (let i = 0; i < this.count; i += 1) n += this.detected[i]!;
    return n;
  }

  /**
   * Appends one sample. `detection === null` records "no person in this frame" (all zeros,
   * `detected = 0`). Times must not decrease.
   */
  append(timeSec: number, detection: PoseDetection | null): void {
    if (!Number.isFinite(timeSec)) throw new RangeError(`Sample time must be finite (got ${timeSec})`);
    if (timeSec < this.lastTime) throw new RangeError(`Sample times must not decrease (${timeSec} after ${this.lastTime})`);
    if (this.count === this.times.length) this.grow();
    const i = this.count;
    this.times[i] = timeSec;
    if (detection) {
      if (detection.landmarks.length !== LM_FRAME) throw new RangeError(`Expected ${LM_FRAME} landmark values, got ${detection.landmarks.length}`);
      this.landmarks.set(detection.landmarks, i * LM_FRAME);
      if (detection.world) {
        if (detection.world.length !== WORLD_FRAME) throw new RangeError(`Expected ${WORLD_FRAME} world values, got ${detection.world.length}`);
        this.world.set(detection.world, i * WORLD_FRAME);
        this.anyWorld = true;
      }
      this.detected[i] = 1;
    }
    // Buffers start zeroed and are never reused, so a missing detection needs no writes.
    this.lastTime = timeSec;
    this.count += 1;
  }

  finalize(meta: SequenceMeta): PoseSequence {
    const n = this.count;
    return {
      version: 1,
      times: this.times.slice(0, n),
      landmarks: this.landmarks.slice(0, n * LM_FRAME),
      world: this.anyWorld ? this.world.slice(0, n * WORLD_FRAME) : null,
      detected: this.detected.slice(0, n),
      aspect: meta.aspect,
      mirrored: meta.mirrored,
      model: meta.model,
      sampleFps: meta.sampleFps,
    };
  }

  private grow(): void {
    const cap = this.times.length * 2;
    const times = new Float32Array(cap);
    times.set(this.times);
    const landmarks = new Float32Array(cap * LM_FRAME);
    landmarks.set(this.landmarks);
    const world = new Float32Array(cap * WORLD_FRAME);
    world.set(this.world);
    const detected = new Uint8Array(cap);
    detected.set(this.detected);
    this.times = times;
    this.landmarks = landmarks;
    this.world = world;
    this.detected = detected;
  }
}

/** Share of frames with a detected person, 0..1 (0 for an empty sequence). */
export function detectedRatio(seq: PoseSequence): number {
  const n = seq.detected.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += seq.detected[i]!;
  return sum / n;
}

/**
 * Frames whose time lies in [startSec, endSec), copied into a new exactly-sized sequence.
 * `toleranceSec` widens both ends (Float32 times are rounded), default 1 ms.
 */
export function slicePoseSequence(seq: PoseSequence, startSec: number, endSec: number, toleranceSec = 1e-3): PoseSequence {
  const n = seq.times.length;
  let from = 0;
  while (from < n && seq.times[from]! < startSec - toleranceSec) from += 1;
  let to = from;
  while (to < n && seq.times[to]! < endSec - toleranceSec) to += 1;
  return {
    ...seq,
    times: seq.times.slice(from, to),
    landmarks: seq.landmarks.slice(from * LM_FRAME, to * LM_FRAME),
    world: seq.world ? seq.world.slice(from * WORLD_FRAME, to * WORLD_FRAME) : null,
    detected: seq.detected.slice(from, to),
  };
}

/** Structural check for sequences read back from storage. Returns a reason, or null when valid. */
export function validatePoseSequence(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return 'not an object';
  const seq = value as Partial<PoseSequence>;
  if (seq.version !== 1) return `unknown version ${String(seq.version)}`;
  if (!(seq.times instanceof Float32Array)) return 'times is not a Float32Array';
  if (!(seq.landmarks instanceof Float32Array)) return 'landmarks is not a Float32Array';
  if (!(seq.detected instanceof Uint8Array)) return 'detected is not a Uint8Array';
  if (seq.world !== null && !(seq.world instanceof Float32Array)) return 'world is neither null nor a Float32Array';
  const n = seq.times.length;
  if (seq.landmarks.length !== n * LM_FRAME) return 'landmarks length does not match the frame count';
  if (seq.detected.length !== n) return 'detected length does not match the frame count';
  if (seq.world && seq.world.length !== n * WORLD_FRAME) return 'world length does not match the frame count';
  if (typeof seq.aspect !== 'number' || !(seq.aspect > 0)) return 'aspect is not a positive number';
  if (typeof seq.mirrored !== 'boolean') return 'mirrored is not a boolean';
  if (typeof seq.model !== 'string') return 'model is not a string';
  if (typeof seq.sampleFps !== 'number' || !(seq.sampleFps >= 0)) return 'sampleFps is not a number';
  for (let i = 1; i < n; i += 1) if (seq.times[i]! < seq.times[i - 1]!) return 'times are not ascending';
  return null;
}
