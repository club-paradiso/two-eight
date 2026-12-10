/**
 * Camera + recording engine (no React). See each module for details:
 *  - camera.ts      CameraSession (open with fallbacks, switchFacing, devices, events), queryPermission
 *  - recorder.ts    Recorder (MediaRecorder with timeslices, guards, crash journal, precise start time)
 *  - alignment.ts   capture-time alignment + choosing between capture and audio estimates
 *  - audio-offset.ts estimateAudioOffset (onset-envelope cross-correlation)
 *  - save.ts        saveRecording / discardRecording / recoverRecording
 *  - journal.ts     crash journal (interrupted takes)
 *  - filename.ts    exportFileName
 */
export {
  acquireStream,
  browserCameraEnvironment,
  CameraSession,
  queryPermission,
  type AcquireResult,
  type CameraDevice,
  type CameraEnvironment,
  type CameraEvents,
  type CameraSettings,
  type CameraState,
  type DeviceList,
  type MediaDevicesLike,
  type PermissionStateResult,
  type PermissionsLike,
  type SwitchResult,
} from './camera';
export {
  DEFAULT_FRAME_RATE,
  DEFAULT_RESOLUTION,
  RECORDING_AUDIO_CONSTRAINTS,
  REDUCED_RESOLUTION,
  videoConstraintSteps,
  type CameraOpenOptions,
  type Facing,
  type Resolution,
  type VideoStep,
  type VideoStepId,
} from './constraints';
export {
  CameraError,
  mapGetUserMediaError,
  RecorderError,
  SaveRecordingError,
  type CameraErrorCode,
  type RecorderErrorCode,
  type SaveRecordingErrorCode,
} from './errors';
export {
  DEFAULT_AUDIO_BPS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_DURATION_SEC,
  DEFAULT_VIDEO_BPS,
  durationsAgree,
  MIN_RECORDING_BYTES,
  Recorder,
  type MediaRecorderCtor,
  type MediaRecorderLike,
  type RecorderDeps,
  type RecorderEvents,
  type RecorderOptions,
  type RecorderProgress,
  type RecorderStartInfo,
  type RecorderState,
  type RecorderWarning,
  type RecordingResult,
  type StopReason,
} from './recorder';
export {
  alignmentFromCapture,
  chooseAlignment,
  recordingTimeForReference,
  referenceTimeForRecording,
  type AlignmentChoice,
  type CaptureAlignment,
  type CaptureTiming,
} from './alignment';
export { crossCorrelate, ENVELOPE_RATE, estimateAudioOffset, onsetEnvelope, type AudioOffsetOptions, type AudioOffsetResult } from './audio-offset';
export {
  discardRecording,
  recoverRecording,
  saveRecording,
  type RecoveredRecording,
  type SavableRecording,
  type SaveRecordingDeps,
  type SaveRecordingOptions,
} from './save';
export {
  clearRecordingJournal,
  defaultJournal,
  idbRecordingJournal,
  JOURNAL_DB_NAME,
  listInterruptedRecordings,
  type JournalContext,
  type JournalEntry,
  type RecordingJournal,
} from './journal';
export { exportFileName, sanitizeFileStem } from './filename';
