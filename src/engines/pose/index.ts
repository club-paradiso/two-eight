/**
 * On-device pose estimation (MediaPipe Pose Landmarker, self-hosted). Frames never leave the
 * browser; the only network use is loading `/mediapipe/*` and `/models/*` from this origin.
 *
 * Browser-only entry points: createPoseEstimator, analyzeVideoPoses, createLivePoseTracker.
 * Everything else is pure and runs in Node.
 */
export * from './types';
export { PoseError, PoseAbortError, isPoseError, isAbortError, type PoseErrorCode } from './errors';
export {
  createPoseEstimator,
  planBackends,
  detectBackendEnvironment,
  fitWithin,
  isSoftwareRenderer,
  DEFAULT_MIN_CONFIDENCE,
  type PoseEstimator,
  type PoseEstimatorOptions,
  type PoseEstimatorStats,
  type PoseFrame,
  type BackendFailure,
  type BackendEnvironment,
} from './estimator';
export type { PoseRunningMode, PoseDelegate } from './runtime';
export { analyzeVideoPoses, type AnalyzeVideoOptions, type AnalyzeStats } from './analyze';
export { createLivePoseTracker, type LivePoseTracker, type LivePoseTrackerOptions, type LiveTrackerStats, type LiveResultInfo } from './live';
export { getCachedPoses, cachePoses, cacheSatisfies, POSE_CACHE_VERSION, type PoseCacheParams } from './cache';
export { createPauseController, type PauseController, type PauseSignal } from './pause';
export { AdaptiveRateController, type AdaptiveRateOptions, type RateChange } from './adaptive';
export { OneEuroFilter, LandmarkSmoother, DEFAULT_ONE_EURO, type OneEuroParams, type LandmarkSmootherOptions } from './smoothing';
export { selectMainPerson, personProminence, MainPersonTracker, type MainPersonOptions } from './select';
export { boxFromLandmarks, majorJointScore, makeDetection, boxIou, packLandmarks, packWorld, VISIBLE_THRESHOLD } from './geometry';
export { PoseSequenceBuilder, slicePoseSequence, detectedRatio, validatePoseSequence, type SequenceMeta } from './sequence';
export { samplingSchedule, END_GUARD_SEC, type SamplingScheduleInput } from './schedule';
export { LatencyWindow, RateMeter } from './stats';
export { MonotonicTimestamps } from './clock';
