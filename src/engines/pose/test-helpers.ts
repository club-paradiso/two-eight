/** Test-only: synthetic detections. */
import { makeDetection } from './geometry';
import { LANDMARK_COUNT, LM_STRIDE, WORLD_STRIDE, type PoseDetection } from './types';

/** A person whose landmarks spread uniformly over the box [x, y, w, h], all with `visibility`. */
export function fakeDetection(box: [number, number, number, number], visibility = 0.9, withWorld = true): PoseDetection {
  const lm = new Float32Array(LANDMARK_COUNT * LM_STRIDE);
  for (let i = 0; i < LANDMARK_COUNT; i += 1) {
    const fx = (i % 6) / 5;
    const fy = Math.floor(i / 6) / 5;
    lm[i * LM_STRIDE] = box[0] + fx * box[2];
    lm[i * LM_STRIDE + 1] = box[1] + Math.min(1, fy) * box[3];
    lm[i * LM_STRIDE + 2] = 0;
    lm[i * LM_STRIDE + 3] = visibility;
  }
  const world = withWorld ? new Float32Array(LANDMARK_COUNT * WORLD_STRIDE).fill(0.1) : null;
  return makeDetection(lm, world);
}
