import { LANDMARK_COUNT, LM } from '@/engines/pose/types';
import type { BodyPart, JointName, SegmentName } from './types';

/** Virtual points appended after the 33 landmarks. */
export const SHOULDER_CENTRE = LANDMARK_COUNT;
export const HIP_CENTRE = LANDMARK_COUNT + 1;
export const EXTENDED_POINT_COUNT = LANDMARK_COUNT + 2;

export const BODY_PARTS: readonly BodyPart[] = ['leftArm', 'rightArm', 'leftLeg', 'rightLeg', 'torso'];
export const LIMB_PARTS: readonly BodyPart[] = ['leftArm', 'rightArm', 'leftLeg', 'rightLeg'];

export interface SegmentDef {
  key: SegmentName;
  /** Direction is measured from → to. */
  from: number;
  to: number;
  part: BodyPart;
  /** The joint the segment starts at: the one to correct when only this segment is off. */
  joint?: JointName;
  /** True for the segment nearer the torso (upper arm, thigh). */
  proximal: boolean;
  /**
   * Share in pooled scores. The three torso lines get half weight: almost every dancer stands
   * roughly upright, so they agree by default and would otherwise inflate the overall score.
   */
  weight: number;
  group: 'upper' | 'lower' | 'core';
}

/**
 * The 2D directions that are compared. A direction does not depend on how long the performer's
 * limbs are, how far they stand from the camera or where they are in the picture.
 */
export const SEGMENTS: readonly SegmentDef[] = [
  { key: 'leftUpperArm', from: LM.LEFT_SHOULDER, to: LM.LEFT_ELBOW, part: 'leftArm', joint: 'leftShoulder', proximal: true, weight: 1, group: 'upper' },
  { key: 'leftForearm', from: LM.LEFT_ELBOW, to: LM.LEFT_WRIST, part: 'leftArm', joint: 'leftElbow', proximal: false, weight: 1, group: 'upper' },
  { key: 'rightUpperArm', from: LM.RIGHT_SHOULDER, to: LM.RIGHT_ELBOW, part: 'rightArm', joint: 'rightShoulder', proximal: true, weight: 1, group: 'upper' },
  { key: 'rightForearm', from: LM.RIGHT_ELBOW, to: LM.RIGHT_WRIST, part: 'rightArm', joint: 'rightElbow', proximal: false, weight: 1, group: 'upper' },
  { key: 'leftThigh', from: LM.LEFT_HIP, to: LM.LEFT_KNEE, part: 'leftLeg', joint: 'leftHip', proximal: true, weight: 1, group: 'lower' },
  { key: 'leftShin', from: LM.LEFT_KNEE, to: LM.LEFT_ANKLE, part: 'leftLeg', joint: 'leftKnee', proximal: false, weight: 1, group: 'lower' },
  { key: 'rightThigh', from: LM.RIGHT_HIP, to: LM.RIGHT_KNEE, part: 'rightLeg', joint: 'rightHip', proximal: true, weight: 1, group: 'lower' },
  { key: 'rightShin', from: LM.RIGHT_KNEE, to: LM.RIGHT_ANKLE, part: 'rightLeg', joint: 'rightKnee', proximal: false, weight: 1, group: 'lower' },
  { key: 'shoulderLine', from: LM.RIGHT_SHOULDER, to: LM.LEFT_SHOULDER, part: 'torso', proximal: false, weight: 0.5, group: 'upper' },
  { key: 'hipLine', from: LM.RIGHT_HIP, to: LM.LEFT_HIP, part: 'torso', proximal: false, weight: 0.5, group: 'lower' },
  { key: 'spine', from: HIP_CENTRE, to: SHOULDER_CENTRE, part: 'torso', proximal: false, weight: 0.5, group: 'core' },
];

export const SEGMENT_COUNT = SEGMENTS.length;
const SPINE = 10;

/**
 * Joint angles used for range of motion: the signed 2D angle of the `limb` segment relative to
 * its `base` segment (upper arm and thigh against the spine, forearm against the upper arm, shin
 * against the thigh). Being relative, it ignores a lean or roll of the whole body.
 */
export const JOINT_ANGLES: ReadonlyArray<{ joint: JointName; part: BodyPart; base: number; limb: number; proximal: boolean }> = [
  { joint: 'leftShoulder', part: 'leftArm', base: SPINE, limb: 0, proximal: true },
  { joint: 'leftElbow', part: 'leftArm', base: 0, limb: 1, proximal: false },
  { joint: 'rightShoulder', part: 'rightArm', base: SPINE, limb: 2, proximal: true },
  { joint: 'rightElbow', part: 'rightArm', base: 2, limb: 3, proximal: false },
  { joint: 'leftHip', part: 'leftLeg', base: SPINE, limb: 4, proximal: true },
  { joint: 'leftKnee', part: 'leftLeg', base: 4, limb: 5, proximal: false },
  { joint: 'rightHip', part: 'rightLeg', base: SPINE, limb: 6, proximal: true },
  { joint: 'rightKnee', part: 'rightLeg', base: 6, limb: 7, proximal: false },
];
