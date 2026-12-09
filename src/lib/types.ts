/**
 * Two-Eight domain model.
 *
 * Every user-owned record carries `createdAt`, `updatedAt` and an optional
 * `deletedAt` tombstone. Those three fields are the whole contract the sync
 * engine relies on (last-writer-wins per record, tombstones win ties).
 *
 * Fields that describe a song or a dancer (artist, difficulty, BPM …) are only
 * ever filled in by the user or by a measurement we can show our work for.
 * Nothing here is generated to "look complete".
 */

export type ID = string;
/** Milliseconds since epoch. */
export type Timestamp = number;

export interface SyncedRecord {
  id: ID;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  deletedAt?: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Projects (one choreography)                                         */
/* ------------------------------------------------------------------ */

export type ProjectStatus = 'new' | 'learning' | 'completed';

export interface Project extends SyncedRecord {
  /** Choreography title shown everywhere. */
  title: string;
  songTitle?: string;
  artist?: string;
  album?: string;
  genre?: string;
  /** 1 (easy) – 5 (hard). User-assessed only. */
  difficulty?: 1 | 2 | 3 | 4 | 5;
  /** The member / dancer the user is learning. Free text, never inferred. */
  targetMember?: string;
  tags: string[];
  status: ProjectStatus;
  favorite: boolean;
  notes: string;
  primarySourceId?: ID;
  lastPracticedAt?: Timestamp;
  /** Small JPEG data URL captured from a local frame, or a YouTube thumbnail URL. */
  thumbnail?: string;
  /** True for the optional, clearly labelled demo project. */
  demo?: boolean;
}

export interface Collection extends SyncedRecord {
  name: string;
  projectIds: ID[];
}

/* ------------------------------------------------------------------ */
/* Video sources                                                       */
/* ------------------------------------------------------------------ */

export type SourceKind = 'local' | 'youtube' | 'recording' | 'cloud';

export type SourceRole =
  | 'reference'
  | 'mirrored'
  | 'slow'
  | 'tutorial'
  | 'member-focus'
  | 'practice'
  | 'other';

export const SOURCE_ROLES: readonly SourceRole[] = ['reference', 'mirrored', 'slow', 'tutorial', 'member-focus', 'practice', 'other'];

/** Where the bytes of a local / recorded video live on this device. */
export type BlobLocation =
  | 'opfs'
  | 'idb'
  /** A File System Access handle (desktop Chromium). Zero-copy, needs re-permission after restart. */
  | 'handle'
  /** Metadata only: the media must be re-linked (or downloaded from the cloud) on this device. */
  | 'none';

export type FitMode = 'fit' | 'fill';

export interface ViewState {
  mirror: boolean;
  /** 1 = no zoom. */
  zoom: number;
  /** Pan in normalised stage units, -1..1 on each axis. */
  panX: number;
  panY: number;
  rotation: 0 | 90 | 180 | 270;
  fit: FitMode;
}

export const DEFAULT_VIEW: ViewState = {
  mirror: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  rotation: 0,
  fit: 'fit',
};

export interface SourceRecord extends SyncedRecord {
  projectId: ID;
  kind: SourceKind;
  role: SourceRole;
  title: string;

  /* local + recording + cloud */
  fileName?: string;
  mime?: string;
  sizeBytes?: number;
  lastModified?: Timestamp;
  storage?: BlobLocation;
  blobKey?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  /** null = could not be determined on this browser. */
  hasAudio?: boolean | null;

  /* youtube */
  youtubeId?: string;
  youtubeChannel?: string;
  thumbnailUrl?: string;

  /* cloud */
  cloudPath?: string;
  cloudUploadedAt?: Timestamp;

  /* recording */
  referenceSourceId?: ID;
  /**
   * Alignment against the reference: recordingTime = referenceTime + alignOffsetSec.
   * Set when recording starts (known), refined manually or by motion correlation.
   */
  alignOffsetSec?: number;
  alignOrigin?: 'capture' | 'manual' | 'auto';
  /** Whether the saved pixels are already horizontally flipped (selfie preview baked in). */
  recordedMirrored?: boolean;

  view?: ViewState;
}

/* ------------------------------------------------------------------ */
/* Timeline annotations                                                */
/* ------------------------------------------------------------------ */

export type SectionKind =
  | 'intro'
  | 'verse'
  | 'pre-chorus'
  | 'chorus'
  | 'dance-break'
  | 'bridge'
  | 'final-chorus'
  | 'outro'
  | 'custom';

export const SECTION_KINDS: SectionKind[] = [
  'intro',
  'verse',
  'pre-chorus',
  'chorus',
  'dance-break',
  'bridge',
  'final-chorus',
  'outro',
  'custom',
];

export type SectionColor = 'lime' | 'sky' | 'coral' | 'lilac' | 'amber' | 'mint' | 'rose' | 'sand';

export const SECTION_COLORS: Record<SectionColor, string> = {
  lime: '#d5fa76',
  sky: '#7cc7f2',
  coral: '#ff9b7a',
  lilac: '#b9a7f5',
  amber: '#f2c14e',
  mint: '#7bd8b4',
  rose: '#f58bb0',
  sand: '#c9b99a',
};

export interface Section extends SyncedRecord {
  projectId: ID;
  /** Sections live on one source's time axis; other sources of the same song have different timing. */
  sourceId: ID;
  name: string;
  kind: SectionKind;
  startSec: number;
  endSec: number;
  color: SectionColor;
  /** Preferred playback rate when practising this section. */
  defaultRate?: number;
  /** 1–5 self-assessed confidence. */
  selfConfidence?: 1 | 2 | 3 | 4 | 5;
  completed?: boolean;
  origin: 'manual' | 'suggested';
}

export interface Bookmark extends SyncedRecord {
  projectId: ID;
  sourceId: ID;
  timeSec: number;
  label: string;
}

/** A still the user (or the key-pose detector) pinned on the timeline. */
export interface KeyFrame extends SyncedRecord {
  projectId: ID;
  sourceId: ID;
  timeSec: number;
  label?: string;
  origin: 'manual' | 'auto';
  /** Small JPEG data URL. Local only — stripped before cloud sync. */
  thumb?: string;
}

/* ------------------------------------------------------------------ */
/* Beat grid                                                           */
/* ------------------------------------------------------------------ */

export interface TempoSegment {
  /** Media time at which this tempo starts. For the first segment this is the anchor: the first "1". */
  startSec: number;
  bpm: number;
}

/**
 * A count grid on one source's time axis.
 *
 * Beat index 0 sits at `segments[0].startSec`. Beats before the anchor have
 * negative indices, which is how pick-up counts are represented.
 * Count label = ((beatIndex + countOffset) mod countsPerPhrase) + 1.
 */
export interface BeatGrid extends SyncedRecord {
  /** Same as `sourceId`: one grid per source. */
  projectId: ID;
  sourceId: ID;
  /** Sorted by `startSec`, never empty. More than one entry = tempo change. */
  segments: TempoSegment[];
  countsPerPhrase: number;
  /** Shifts labels without moving beats (0..countsPerPhrase-1). */
  countOffset: number;
  /** How many counts before the anchor the choreography starts ("5-6-7-8" lead-in = 4). */
  pickupCounts: number;
  origin: 'manual' | 'tap' | 'auto';
  /** 0..1, only present for `auto`. */
  confidence?: number;
}

/* ------------------------------------------------------------------ */
/* Practice                                                            */
/* ------------------------------------------------------------------ */

export type PracticeMode =
  | 'watch'
  | 'breakdown'
  | 'progressive'
  | 'chain'
  | 'mirror'
  | 'camera'
  | 'record'
  | 'performance';

export interface SectionPracticeStat {
  loops: number;
  activeSec: number;
  maxRate: number;
}

export interface PracticeSession extends SyncedRecord {
  projectId: ID;
  sourceId: ID;
  startedAt: Timestamp;
  endedAt: Timestamp;
  /** Seconds the reference was actually playing (wall clock), not the time the page was open. */
  activeSec: number;
  mode: PracticeMode;
  loopsCompleted: number;
  /** Wall-clock seconds spent at each playback rate, keyed by rate (e.g. "0.75"). */
  rateSeconds: Record<string, number>;
  /** Keyed by section id. */
  sections: Record<ID, SectionPracticeStat>;
  selfConfidence?: 1 | 2 | 3 | 4 | 5;
  note?: string;
}

/* ------------------------------------------------------------------ */
/* Analyses (local caches, recomputable)                               */
/* ------------------------------------------------------------------ */

export type AnalysisKind = 'waveform' | 'beats' | 'pose' | 'motion' | 'tracking' | 'thumbs' | 'comparison';

export interface AnalysisRecord<T = unknown> {
  /** `${sourceId}:${kind}` (comparison: `${recordingId}:comparison`). */
  id: string;
  sourceId: ID;
  projectId: ID;
  kind: AnalysisKind;
  /** Bumped when the algorithm changes so stale caches are recomputed. */
  version: number;
  createdAt: Timestamp;
  params?: Record<string, unknown>;
  data: T;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export type Language = 'ko' | 'en';
export type ThemePreference = 'system' | 'dark' | 'light';
export type PerformanceProfile = 'lite' | 'balanced' | 'advanced';

export interface Settings {
  language: Language | 'system';
  theme: ThemePreference;
  motion: 'system' | 'reduce';
  profile: PerformanceProfile | 'auto';
  /** Minutes. 0 = no goal. */
  dailyGoalMin: number;
  weeklyGoalMin: number;
  keepAwake: boolean;
  defaultRate: number;
  preservePitch: boolean;
  countInBeats: 0 | 4 | 8;
  metronome: boolean;
  metronomeVolume: number;
  spokenCount: boolean;
  restBetweenLoopsSec: number;
  camera: {
    deviceId?: string;
    facing: 'user' | 'environment';
    mirrorPreview: boolean;
    recordAudio: boolean;
  };
  /** Voice commands use the browser's speech service, which may be cloud-backed. Off until the user opts in. */
  voiceCommandsConsent: boolean;
  cloudSyncEnabled: boolean;
  /** Shown once, dismissible. */
  dismissed: Record<string, true>;
  updatedAt: Timestamp;
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'system',
  theme: 'system',
  motion: 'system',
  profile: 'auto',
  dailyGoalMin: 0,
  weeklyGoalMin: 0,
  keepAwake: true,
  defaultRate: 1,
  preservePitch: true,
  countInBeats: 4,
  metronome: false,
  metronomeVolume: 0.6,
  spokenCount: false,
  restBetweenLoopsSec: 0,
  camera: {
    facing: 'user',
    mirrorPreview: true,
    recordAudio: false,
  },
  voiceCommandsConsent: false,
  cloudSyncEnabled: false,
  dismissed: {},
  updatedAt: 0,
};

/* ------------------------------------------------------------------ */
/* Store map                                                           */
/* ------------------------------------------------------------------ */

/** Stores that hold user-authored records and take part in backup + sync. */
export interface SyncedStores {
  projects: Project;
  sources: SourceRecord;
  sections: Section;
  beatGrids: BeatGrid;
  bookmarks: Bookmark;
  keyframes: KeyFrame;
  sessions: PracticeSession;
  collections: Collection;
}

export type SyncedStoreName = keyof SyncedStores;

export const SYNCED_STORE_NAMES: SyncedStoreName[] = [
  'projects',
  'sources',
  'sections',
  'beatGrids',
  'bookmarks',
  'keyframes',
  'sessions',
  'collections',
];
