/**
 * Pose comparison engine: how closely a user's recording follows a reference, split into
 * TIMING (when things happen) and SHAPE (what the body looks like), with every number traceable
 * to measurements and suppressed when the pose data cannot support it.
 *
 * Pure TypeScript, no DOM, no React: runs in Node, in the browser and in a Web Worker.
 */
export type {
  BodyPart,
  CompareOptions,
  ComparisonResult,
  CountLabel,
  CountLabeller,
  CurvePoint,
  FeedbackEvidence,
  FeedbackItem,
  FeedbackKind,
  InsufficientReason,
  JointName,
  MethodInfo,
  NormalizedFrame,
  PartScore,
  ReviewRange,
  SegmentName,
  ShapeResult,
  TimingResult,
  TimingWindow,
} from './types';

export { comparePoses, COMPARISON_METHOD_VERSION, MIN_RANGE_SEC } from './compare';
export { dtw } from './dtw';
export { normalizeFrame } from './normalize';
export { resampleSequence } from './resample';
export { beatsFromCounter, estimateLag } from './timing';
