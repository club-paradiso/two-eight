/**
 * Why a moment was picked as a key pose:
 *  - 'hold': the body stays (nearly) still for at least `minHoldSec`.
 *  - 'pause': a clear, brief dip of motion between two movements (a hit / a stop).
 *  - 'direction-change': limbs carrying most of the motion reverse direction while the body keeps moving.
 */
export type KeyPoseReason = 'hold' | 'pause' | 'direction-change';

export interface KeyPose {
  /** Time of the pose; equal to the beat time when it was snapped to a beat. */
  timeSec: number;
  /** 0..1: how clearly the pose stands out (stillness / dip depth / reversal share, and distinctness from the previous key pose). */
  score: number;
  reason: KeyPoseReason;
  /** The low-motion stretch for a hold; startSec = endSec = the detection time otherwise. Never snapped. */
  startSec: number;
  endSec: number;
  /** Time found by the analysis before snapping. */
  detectedSec: number;
  /** Index into the `beatTimesSec` option when snapped, else null. */
  beatIndex: number | null;
}

export interface MotionTransition {
  /** When the body leaves key pose `fromKeyPose` (end of its hold, or its time). */
  startSec: number;
  /** When it arrives at key pose `toKeyPose` (start of its hold, or its time). */
  endSec: number;
  /** Indices into `keyPoses`. */
  fromKeyPose: number;
  toKeyPose: number;
}

export interface MotionSegment {
  startSec: number;
  endSec: number;
  kind: 'move' | 'hold';
  /** Mean intensity of the segment's frames (torso lengths per second). */
  meanIntensity: number;
}

export interface MotionOptions {
  /** Minimum landmark visibility to trust a joint. Default 0.5. */
  minVisibility?: number;
  /** A low-motion stretch must last this long to be a hold. Default 0.25 s. */
  minHoldSec?: number;
  /** Key poses closer together than this are merged (the stronger one stays). Default 0.4 s. */
  minKeyPoseGapSec?: number;
  /** Keep at most this many key poses (the highest scores). Default: no limit. */
  maxKeyPoses?: number;
  /** Beat times on the sequence's time axis; key poses near a beat are moved onto it. */
  beatTimesSec?: readonly number[];
  /** How far a key pose may be moved onto a beat. Default min(0.15 s, 30 % of the median beat interval). */
  snapToleranceSec?: number;
}

export interface MotionLevels {
  /** 10th / 90th percentile of the intensity, torso lengths per second. */
  low: number;
  high: number;
  /** Below this the body counts as holding still. */
  holdThreshold: number;
  /** Intensity that landmark jitter alone would produce on a still body (estimated from the data). */
  jitter: number;
  /** 'still': nothing but jitter; 'steady': moving without pauses; 'varied': moves and pauses alternate. */
  character: 'still' | 'steady' | 'varied';
}

export interface MotionAnalysis {
  version: 1;
  /** 'insufficient' when fewer than half the frames carry a usable pose, or less than a second does. */
  status: 'ok' | 'insufficient';
  reason?: 'pose-not-visible' | 'too-short';
  /** Copy of the sequence's sample times; index-aligned with `intensity`. */
  times: number[];
  /**
   * Motion energy per frame: visibility-weighted mean speed of the 12 major joints in torso lengths
   * per second (isotropic image space, lightly smoothed, whole-body travel included, so a travelling
   * step counts as motion, and so would a moving camera). null where the pose is not usable.
   */
  intensity: Array<number | null>;
  /** Sorted by time. Empty when `status` is 'insufficient' or the body only stands still. */
  keyPoses: KeyPose[];
  /** The moves between consecutive key poses, sorted by time. */
  transitions: MotionTransition[];
  /** Partition of the usable stretches into holds and moves (gaps without a pose are left out). */
  segments: MotionSegment[];
  /** Share of frames with a usable pose. */
  validRatio: number;
  /** The levels the classification used, for audit. null when they could not be computed. */
  levels: MotionLevels | null;
}
