import {
  SECTION_COLORS,
  SECTION_KINDS,
  type BeatGrid,
  type Bookmark,
  type Collection,
  type KeyFrame,
  type PracticeSession,
  type Project,
  type Section,
  type SourceRecord,
  type SyncedStoreName,
  type SyncedStores,
} from '@/lib/types';

/**
 * Hand-written validators for anything that crosses a trust boundary:
 * backup files chosen by the user and rows pulled from the cloud.
 * They coerce nothing silently — a record is either valid (possibly with unknown
 * extra fields dropped) or rejected with a reason.
 */

export type Validation<T> = { ok: true; value: T } | { ok: false; reason: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 2000): v is string => typeof v === 'string' && v.length <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128 && /^[\w.:-]+$/.test(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isTime = (v: unknown): v is number => isNum(v) && v >= 0 && v < 4_102_444_800_000 * 10;
const optional = <T>(v: unknown, check: (x: unknown) => x is T): v is T | undefined => v === undefined || check(v);
const isOptStr = (v: unknown): v is string | undefined => optional(v, (x): x is string => isStr(x));
const isSec = (v: unknown): v is number => isNum(v) && v >= 0 && v <= 60 * 60 * 24;
const is1to5 = (v: unknown): v is 1 | 2 | 3 | 4 | 5 => v === 1 || v === 2 || v === 3 || v === 4 || v === 5;

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

function base(v: Record<string, unknown>): string | null {
  if (!isId(v.id)) return 'id';
  if (!isTime(v.createdAt)) return 'createdAt';
  if (!isTime(v.updatedAt)) return 'updatedAt';
  if (!optional(v.deletedAt, isTime)) return 'deletedAt';
  return null;
}

/** A tombstone only needs identity + timestamps (+ parent ids when present). */
function tombstone(v: Record<string, unknown>): Record<string, unknown> | null {
  if (v.deletedAt === undefined) return null;
  const out: Record<string, unknown> = {
    id: v.id,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    deletedAt: v.deletedAt,
  };
  if (isId(v.projectId)) out.projectId = v.projectId;
  if (isId(v.sourceId)) out.sourceId = v.sourceId;
  return out;
}

function validateProject(v: Record<string, unknown>): Validation<Project> {
  if (!isStr(v.title, 300) || v.title.length === 0) return fail('title');
  for (const key of ['songTitle', 'artist', 'album', 'genre', 'targetMember'] as const) {
    if (!optional(v[key], (x): x is string => isStr(x, 300))) return fail(key);
  }
  if (!optional(v.difficulty, is1to5)) return fail('difficulty');
  if (!Array.isArray(v.tags) || v.tags.length > 64 || !v.tags.every((t) => isStr(t, 64))) return fail('tags');
  if (v.status !== 'new' && v.status !== 'learning' && v.status !== 'completed') return fail('status');
  if (typeof v.favorite !== 'boolean') return fail('favorite');
  if (!isStr(v.notes, 20_000)) return fail('notes');
  if (!optional(v.primarySourceId, isId)) return fail('primarySourceId');
  if (!optional(v.lastPracticedAt, isTime)) return fail('lastPracticedAt');
  if (!optional(v.thumbnail, (x): x is string => isStr(x, 400_000) && isSafeImageRef(x))) return fail('thumbnail');
  if (!optional(v.demo, (x): x is boolean => typeof x === 'boolean')) return fail('demo');
  return {
    ok: true,
    value: pick(v, [
      'id', 'createdAt', 'updatedAt', 'title', 'songTitle', 'artist', 'album', 'genre', 'difficulty',
      'targetMember', 'tags', 'status', 'favorite', 'notes', 'primarySourceId', 'lastPracticedAt', 'thumbnail', 'demo',
    ]) as unknown as Project,
  };
}

/** Thumbnails may only be inline JPEG/PNG/WebP data or YouTube's image host — never an arbitrary URL. */
export function isSafeImageRef(value: string): boolean {
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'i.ytimg.com';
  } catch {
    return false;
  }
}

const YT_ID = /^[\w-]{11}$/;

function validateSource(v: Record<string, unknown>): Validation<SourceRecord> {
  if (!isId(v.projectId)) return fail('projectId');
  if (v.kind !== 'local' && v.kind !== 'youtube' && v.kind !== 'recording' && v.kind !== 'cloud') return fail('kind');
  const roles = ['reference', 'mirrored', 'slow', 'tutorial', 'member-focus', 'practice', 'other'];
  if (!isStr(v.role) || !roles.includes(v.role)) return fail('role');
  if (!isStr(v.title, 300)) return fail('title');
  if (!isOptStr(v.fileName) || !isOptStr(v.mime)) return fail('file');
  if (!optional(v.sizeBytes, (x): x is number => isNum(x) && x >= 0)) return fail('sizeBytes');
  if (!optional(v.lastModified, isTime)) return fail('lastModified');
  if (!optional(v.storage, (x): x is string => x === 'opfs' || x === 'idb' || x === 'handle' || x === 'none')) return fail('storage');
  if (!optional(v.blobKey, isId)) return fail('blobKey');
  if (!optional(v.durationSec, isSec)) return fail('durationSec');
  if (!optional(v.width, isNum) || !optional(v.height, isNum)) return fail('dimensions');
  if (!(v.hasAudio === undefined || v.hasAudio === null || typeof v.hasAudio === 'boolean')) return fail('hasAudio');
  if (v.kind === 'youtube' && !(isStr(v.youtubeId) && YT_ID.test(v.youtubeId))) return fail('youtubeId');
  if (!optional(v.youtubeId, (x): x is string => isStr(x) && YT_ID.test(x))) return fail('youtubeId');
  if (!isOptStr(v.youtubeChannel)) return fail('youtubeChannel');
  if (!optional(v.thumbnailUrl, (x): x is string => isStr(x, 400_000) && isSafeImageRef(x))) return fail('thumbnailUrl');
  if (!isOptStr(v.cloudPath)) return fail('cloudPath');
  if (!optional(v.cloudUploadedAt, isTime)) return fail('cloudUploadedAt');
  if (!optional(v.referenceSourceId, isId)) return fail('referenceSourceId');
  if (!optional(v.alignOffsetSec, isNum)) return fail('alignOffsetSec');
  if (!optional(v.alignOrigin, (x): x is string => x === 'capture' || x === 'manual' || x === 'auto')) return fail('alignOrigin');
  if (!optional(v.recordedMirrored, (x): x is boolean => typeof x === 'boolean')) return fail('recordedMirrored');
  if (v.view !== undefined) {
    const view = v.view;
    if (!isObj(view)) return fail('view');
    if (typeof view.mirror !== 'boolean' || !isNum(view.zoom) || !isNum(view.panX) || !isNum(view.panY)) return fail('view');
    if (![0, 90, 180, 270].includes(view.rotation as number)) return fail('view.rotation');
    if (view.fit !== 'fit' && view.fit !== 'fill') return fail('view.fit');
  }
  return {
    ok: true,
    value: pick(v, [
      'id', 'createdAt', 'updatedAt', 'projectId', 'kind', 'role', 'title', 'fileName', 'mime', 'sizeBytes',
      'lastModified', 'storage', 'blobKey', 'durationSec', 'width', 'height', 'hasAudio', 'youtubeId',
      'youtubeChannel', 'thumbnailUrl', 'cloudPath', 'cloudUploadedAt', 'referenceSourceId', 'alignOffsetSec',
      'alignOrigin', 'recordedMirrored', 'view',
    ]) as unknown as SourceRecord,
  };
}

function validateSection(v: Record<string, unknown>): Validation<Section> {
  if (!isId(v.projectId) || !isId(v.sourceId)) return fail('parent');
  if (!isStr(v.name, 200)) return fail('name');
  if (!isStr(v.kind) || !SECTION_KINDS.includes(v.kind as Section['kind'])) return fail('kind');
  if (!isSec(v.startSec) || !isSec(v.endSec) || v.endSec < v.startSec) return fail('range');
  // Own keys only: `in` would also accept inherited names such as "constructor" or "toString".
  if (!isStr(v.color) || !Object.prototype.hasOwnProperty.call(SECTION_COLORS, v.color)) return fail('color');
  if (!optional(v.defaultRate, (x): x is number => isNum(x) && x > 0 && x <= 4)) return fail('defaultRate');
  if (!optional(v.selfConfidence, is1to5)) return fail('selfConfidence');
  if (!optional(v.completed, (x): x is boolean => typeof x === 'boolean')) return fail('completed');
  if (v.origin !== 'manual' && v.origin !== 'suggested') return fail('origin');
  return {
    ok: true,
    value: pick(v, [
      'id', 'createdAt', 'updatedAt', 'projectId', 'sourceId', 'name', 'kind', 'startSec', 'endSec', 'color',
      'defaultRate', 'selfConfidence', 'completed', 'origin',
    ]) as unknown as Section,
  };
}

function validateBeatGrid(v: Record<string, unknown>): Validation<BeatGrid> {
  if (!isId(v.projectId) || !isId(v.sourceId)) return fail('parent');
  if (!Array.isArray(v.segments) || v.segments.length === 0 || v.segments.length > 256) return fail('segments');
  let previous = -Infinity;
  for (const segment of v.segments) {
    if (!isObj(segment) || !isNum(segment.startSec) || !isNum(segment.bpm)) return fail('segment');
    if (segment.bpm < 20 || segment.bpm > 400) return fail('segment.bpm');
    if (segment.startSec <= previous) return fail('segment.order');
    previous = segment.startSec;
  }
  if (!isNum(v.countsPerPhrase) || v.countsPerPhrase < 1 || v.countsPerPhrase > 32) return fail('countsPerPhrase');
  if (!isNum(v.countOffset) || !isNum(v.pickupCounts)) return fail('offsets');
  if (v.origin !== 'manual' && v.origin !== 'tap' && v.origin !== 'auto') return fail('origin');
  if (!optional(v.confidence, (x): x is number => isNum(x) && x >= 0 && x <= 1)) return fail('confidence');
  return {
    ok: true,
    value: pick(v, [
      'id', 'createdAt', 'updatedAt', 'projectId', 'sourceId', 'segments', 'countsPerPhrase', 'countOffset',
      'pickupCounts', 'origin', 'confidence',
    ]) as unknown as BeatGrid,
  };
}

function validateBookmark(v: Record<string, unknown>): Validation<Bookmark> {
  if (!isId(v.projectId) || !isId(v.sourceId)) return fail('parent');
  if (!isSec(v.timeSec)) return fail('timeSec');
  if (!isStr(v.label, 200)) return fail('label');
  return { ok: true, value: pick(v, ['id', 'createdAt', 'updatedAt', 'projectId', 'sourceId', 'timeSec', 'label']) as unknown as Bookmark };
}

function validateKeyFrame(v: Record<string, unknown>): Validation<KeyFrame> {
  if (!isId(v.projectId) || !isId(v.sourceId)) return fail('parent');
  if (!isSec(v.timeSec)) return fail('timeSec');
  if (!isOptStr(v.label)) return fail('label');
  if (v.origin !== 'manual' && v.origin !== 'auto') return fail('origin');
  if (!optional(v.thumb, (x): x is string => isStr(x, 400_000) && isSafeImageRef(x))) return fail('thumb');
  return {
    ok: true,
    value: pick(v, ['id', 'createdAt', 'updatedAt', 'projectId', 'sourceId', 'timeSec', 'label', 'origin', 'thumb']) as unknown as KeyFrame,
  };
}

const MODES = ['watch', 'breakdown', 'progressive', 'chain', 'mirror', 'camera', 'record', 'performance'];

function validateSession(v: Record<string, unknown>): Validation<PracticeSession> {
  if (!isId(v.projectId) || !isId(v.sourceId)) return fail('parent');
  if (!isTime(v.startedAt) || !isTime(v.endedAt) || v.endedAt < v.startedAt) return fail('time');
  if (!isNum(v.activeSec) || v.activeSec < 0 || v.activeSec > 60 * 60 * 24) return fail('activeSec');
  // A session cannot have been active for longer than it lasted (2 s slack for timer granularity).
  if (v.activeSec > (v.endedAt - v.startedAt) / 1000 + 2) return fail('activeSec>duration');
  if (!isStr(v.mode) || !MODES.includes(v.mode)) return fail('mode');
  if (!isNum(v.loopsCompleted) || v.loopsCompleted < 0) return fail('loopsCompleted');
  if (!isObj(v.rateSeconds) || !Object.values(v.rateSeconds).every((x) => isNum(x) && x >= 0)) return fail('rateSeconds');
  if (!isObj(v.sections)) return fail('sections');
  for (const stat of Object.values(v.sections)) {
    if (!isObj(stat) || !isNum(stat.loops) || !isNum(stat.activeSec) || !isNum(stat.maxRate)) return fail('sections.stat');
  }
  if (!optional(v.selfConfidence, is1to5)) return fail('selfConfidence');
  if (!optional(v.note, (x): x is string => isStr(x, 5000))) return fail('note');
  return {
    ok: true,
    value: pick(v, [
      'id', 'createdAt', 'updatedAt', 'projectId', 'sourceId', 'startedAt', 'endedAt', 'activeSec', 'mode',
      'loopsCompleted', 'rateSeconds', 'sections', 'selfConfidence', 'note',
    ]) as unknown as PracticeSession,
  };
}

function validateCollection(v: Record<string, unknown>): Validation<Collection> {
  if (!isStr(v.name, 200)) return fail('name');
  if (!Array.isArray(v.projectIds) || !v.projectIds.every(isId)) return fail('projectIds');
  return { ok: true, value: pick(v, ['id', 'createdAt', 'updatedAt', 'name', 'projectIds']) as unknown as Collection };
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

const VALIDATORS: { [S in SyncedStoreName]: (v: Record<string, unknown>) => Validation<SyncedStores[S]> } = {
  projects: validateProject,
  sources: validateSource,
  sections: validateSection,
  beatGrids: validateBeatGrid,
  bookmarks: validateBookmark,
  keyframes: validateKeyFrame,
  sessions: validateSession,
  collections: validateCollection,
};

export function validateRecord<S extends SyncedStoreName>(store: S, input: unknown): Validation<SyncedStores[S]> {
  if (!isObj(input)) return fail('not an object');
  const baseError = base(input);
  if (baseError) return fail(baseError);
  const dead = tombstone(input);
  if (dead) return { ok: true, value: dead as unknown as SyncedStores[S] };
  return VALIDATORS[store](input);
}
