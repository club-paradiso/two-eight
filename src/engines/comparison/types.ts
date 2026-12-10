/**
 * Public contracts of the pose-comparison engine.
 *
 * Integrity rule that every field below obeys: a number is only present when the pose
 * data supports it. Missing data is `null` / `status: 'insufficient'`, never a guess.
 * The engine produces no prose: every finding carries a machine-readable `kind` plus the
 * measured numbers, and the UI turns that into words.
 */

export type BodyPart = 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg' | 'torso';

export type JointName =
  | 'leftShoulder'
  | 'rightShoulder'
  | 'leftElbow'
  | 'rightElbow'
  | 'leftHip'
  | 'rightHip'
  | 'leftKnee'
  | 'rightKnee';

/** The 2D limb lines that are compared. */
export type SegmentName =
  | 'leftUpperArm'
  | 'leftForearm'
  | 'rightUpperArm'
  | 'rightForearm'
  | 'leftThigh'
  | 'leftShin'
  | 'rightThigh'
  | 'rightShin'
  | 'shoulderLine'
  | 'hipLine'
  | 'spine';

export type InsufficientReason =
  /** Reference has no (usable) pose in the range. */
  | 'reference-unavailable'
  /** The user's pose is not detected / its joints are not visible for most of the range. */
  | 'pose-not-visible'
  /** The compared range is shorter than the minimum (1 s). */
  | 'too-short'
  /**
   * The two bodies are seen so differently in 2D (side-on vs. frontal, very different camera height,
   * one facing the camera and the other facing away) that comparing limb directions would not be fair.
   */
  | 'camera-angle-mismatch'
  /** Both poses exist, but too few moments have both of them trustworthy at the same time. */
  | 'low-confidence';

/** A count position, as the app's beat grid names it. */
export interface CountLabel {
  /** 1-based count inside the phrase (1…8 for an eight-count). */
  count: number;
  /** 1-based phrase number. */
  phrase: number;
}

/** Names the count at a reference time, or null when the time is outside the grid. */
export type CountLabeller = (refTimeSec: number) => CountLabel | null;

export interface CompareOptions {
  /** Range to compare, on the REFERENCE time axis (seconds). Must be at least 1 s long. */
  refStartSec: number;
  refEndSec: number;
  /**
   * Known capture alignment: userTime = refTime + offsetSec. Default 0. A residual lag of up to
   * `maxLagSec` is measured on top of it and reported as timing.
   */
  offsetSec?: number;
  /**
   * The user performed the MIRROR IMAGE of the reference performer (their left = the reference's
   * right), e.g. they faced the reference video and copied it like a mirror. The user's pose is
   * then flipped and its left/right landmarks swapped (`MIRROR_PAIRS`) before comparing.
   *
   * Pixel flips are handled separately and automatically: when exactly one of the two sequences
   * has `PoseSequence.mirrored` set, that flip is undone as well. Do not fold `mirrored` in here.
   */
  userMirrored?: boolean;
  /** Names counts in feedback. Also used to derive beat-aligned timing windows when no beats are given. */
  countAt?: CountLabeller;
  /** Beat times (reference axis). Timing windows then span 4 beats instead of fixed 2 s windows. */
  beatTimesSec?: readonly number[];
  /** Largest |lag| searched on top of `offsetSec`, seconds. Default 0.6. */
  maxLagSec?: number;
  /** Minimum landmark visibility for a joint to be trusted. Default 0.5. */
  minVisibility?: number;
  /** Minimum share of the range in which both poses must be usable at the same time. Default 0.5. */
  minValidRatio?: number;
  /** A measured lag with lower confidence is reported as null. Default 0.25. */
  minTimingConfidence?: number;
  /** Findings with lower confidence are not reported as feedback. Default 0.5. */
  minFeedbackConfidence?: number;
}

export interface TimingWindow {
  /** Reference time range of the window. */
  startSec: number;
  endSec: number;
  /** Positive = the user moves LATER than the reference. null when it cannot be estimated. */
  lagSec: number | null;
  /** 0..1 */
  confidence: number;
}

export interface TimingResult {
  /** Positive = the user moves LATER than the reference (beyond `offsetSec`). null when not measurable. */
  globalLagSec: number | null;
  /** 0..1, from the quality of the correlation peak. */
  confidence: number;
  windows: TimingWindow[];
  /** Grid step of the comparison, seconds; lags are interpolated below it but are not more precise. */
  resolutionSec: number;
}

export interface PartScore {
  /** 0..1, or null when the part was measurable on both sides in less than 40 % of the range. */
  similarity: number | null;
  /** 0..1: share of the range in which the part was measurable on both sides × mean joint confidence. */
  confidence: number;
}

export interface ShapeResult {
  /** 0..1 after removing the global lag; null when not measurable. */
  overall: number | null;
  upperBody: number | null;
  lowerBody: number | null;
  /** 0..1: how much of the range and of the body the scores are based on. */
  confidence: number;
  parts: Record<BodyPart, PartScore>;
}

export interface CurvePoint {
  /** Centre of a 0.25 s bin, reference axis. */
  timeSec: number;
  /** 0..1, null when nothing could be compared in the bin. */
  similarity: number | null;
  /** 0..1 */
  confidence: number;
}

export type FeedbackKind =
  /** The user moved later than the reference. `value` = seconds late. */
  | 'timing-late'
  /** The user moved earlier than the reference. `value` = seconds early. */
  | 'timing-early'
  /** A limb pointed a different way. `value` = mean direction difference in degrees. */
  | 'shape-angle'
  /** A joint moved through a smaller angle range than the reference. `value` = user / reference range. */
  | 'range-smaller'
  /** A joint moved through a larger angle range than the reference. `value` = user / reference range. */
  | 'range-larger';

export interface FeedbackEvidence {
  /** timing: + late / − early, seconds. */
  lagSec?: number;
  /** shape-angle: mean absolute 2D direction difference of `segment`, degrees. */
  angleDiffDeg?: number;
  /**
   * shape-angle: mean absolute difference of the angle at `joint` (the limb against the segment it
   * hangs from: upper arm / thigh against the spine, forearm against upper arm, shin against thigh).
   * Small while `angleDiffDeg` is large means the whole body was tilted, not the joint.
   */
  jointAngleDiffDeg?: number;
  /** shape-angle: the user's segment ended consistently higher / lower in the picture than the reference's. */
  direction?: 'higher' | 'lower';
  /** range-*: 5th–95th percentile range of the joint angle, degrees. */
  refRangeDeg?: number;
  userRangeDeg?: number;
  /** Frame pairs the finding is based on. */
  frames: number;
}

export interface FeedbackItem {
  kind: FeedbackKind;
  category: 'timing' | 'shape';
  /** Where it happened on the reference. */
  refStartSec: number;
  refEndSec: number;
  /** The matching stretch of the user's recording, on the user's own time axis. */
  userStartSec: number;
  userEndSec: number;
  /** Counts at the start / end of the stretch when a `countAt` labeller was given. */
  countStart: CountLabel | null;
  countEnd: CountLabel | null;
  /** null for whole-body timing findings. */
  part: BodyPart | null;
  joint: JointName | null;
  segment: SegmentName | null;
  /** The headline measurement, always ≥ 0; see `kind` for its meaning and `unit`. */
  value: number;
  unit: 'sec' | 'deg' | 'ratio';
  evidence: FeedbackEvidence;
  /** 0..1 */
  confidence: number;
  /** 0..1, used for ordering. */
  severity: number;
}

export interface ReviewRange {
  /** Reference time range worth re-watching. */
  startSec: number;
  endSec: number;
  reason: 'timing' | 'shape';
  /** 0..1 priority: the largest severity of the findings inside. */
  score: number;
}

export interface MethodInfo {
  /** Bumped whenever numbers would change for the same input. */
  version: string;
  /** Technical, human-auditable summary of how the numbers were produced (for a "Details" disclosure). */
  description: string;
  resampleFps: number;
  dtwBandSec: number;
  framesCompared: number;
  /** Whether the user's pose was mirrored before comparing (after combining all mirror flags). */
  mirroredUser: boolean;
}

export interface ComparisonResult {
  status: 'ok' | 'insufficient';
  reason?: InsufficientReason;
  /** Share of the range where BOTH poses were usable. */
  validFrameRatio: number;
  refValidRatio: number;
  userValidRatio: number;
  timing: TimingResult;
  shape: ShapeResult;
  /** Similarity over time (reference axis), 4 points per second, for a timeline heat strip. */
  curve: CurvePoint[];
  /** Most severe first, at most 8. */
  feedback: FeedbackItem[];
  /** Ranges worth re-watching, merged per reason, sorted by start. */
  review: ReviewRange[];
  method: MethodInfo;
}

/** One pose in a camera-independent frame. */
export interface NormalizedFrame {
  /** 33×2 isotropic, origin = hip centre, unit = torso length (shoulder-centre to hip-centre). */
  points: Float32Array;
  /** 33 visibilities. */
  vis: Float32Array;
  /** Detected, and both shoulders and both hips are trusted, so origin and unit are meaningful. */
  valid: boolean;
  /**
   * Torso length and hip centre in isotropic image units (x × aspect, y), so an overlay can
   * map back: image = points × scale + (cx, cy). With `mirror` these describe the mirrored image.
   */
  scale: number;
  cx: number;
  cy: number;
}
