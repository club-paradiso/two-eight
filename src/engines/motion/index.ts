/**
 * Motion analysis of a single pose sequence: how much the body moves over time, where it holds or
 * pauses (key poses), the moves between key poses (transitions) and a hold / move partition.
 *
 * Pure TypeScript, no DOM, no React: runs in Node, in the browser and in a Web Worker.
 */
export type {
  KeyPose,
  KeyPoseReason,
  MotionAnalysis,
  MotionLevels,
  MotionOptions,
  MotionSegment,
  MotionTransition,
} from './types';
export { analyzeMotion } from './analyze';
