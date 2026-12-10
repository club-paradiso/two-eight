import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SYNCED_STORE_NAMES,
  type Project,
  type Settings,
  type SourceRecord,
  type SyncedStoreName,
} from '@/lib/types';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BackupError,
  MAX_BACKUP_BYTES,
  backupFileName,
  createBackup,
  eraseAllLocalData,
  parseBackup,
  restoreBackup,
  sanitizeSettings,
  type BackupDocument,
  type BackupStores,
} from './backup';
import { loadBlob, saveBlob } from './blob-store';
import {
  DB_NAME,
  DB_VERSION,
  closeDatabaseForTests,
  getDB,
  getRecord,
  listAllRecords,
  putAnalysis,
  putRecord,
  putRecords,
  setMeta,
  subscribeToChanges,
  type StoreName,
} from './db';
import {
  addBookmark,
  addKeyFrame,
  addSection,
  addSource,
  createCollection,
  createProject,
  deleteSections,
  saveBeatGrid,
  saveSession,
  toggleInCollection,
} from './library';
import { isSafeImageRef, validateRecord } from './validate';

const T0 = 1_700_000_000_000;

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await deleteDB(DB_NAME);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  await resetDatabase();
});

afterEach(async () => {
  vi.useRealTimers();
  await resetDatabase();
});

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const stamps = { createdAt: T0, updatedAt: T0 };

const rawProject = (extra: Record<string, unknown> = {}) => ({
  id: 'p1',
  title: 'Project',
  tags: [],
  status: 'new',
  favorite: false,
  notes: '',
  ...stamps,
  ...extra,
});
const rawSource = (extra: Record<string, unknown> = {}) => ({
  id: 's1',
  projectId: 'p1',
  kind: 'youtube',
  role: 'reference',
  title: 'Official practice',
  youtubeId: 'dQw4w9WgXcQ',
  ...stamps,
  ...extra,
});
const rawSection = (extra: Record<string, unknown> = {}) => ({
  id: 'sec1',
  projectId: 'p1',
  sourceId: 's1',
  name: 'Chorus',
  kind: 'chorus',
  startSec: 1,
  endSec: 9,
  color: 'lime',
  origin: 'manual',
  ...stamps,
  ...extra,
});
const rawGrid = (extra: Record<string, unknown> = {}) => ({
  id: 's1',
  projectId: 'p1',
  sourceId: 's1',
  segments: [{ startSec: 0.5, bpm: 120 }],
  countsPerPhrase: 8,
  countOffset: 0,
  pickupCounts: 0,
  origin: 'tap',
  ...stamps,
  ...extra,
});
const rawBookmark = (extra: Record<string, unknown> = {}) => ({
  id: 'b1',
  projectId: 'p1',
  sourceId: 's1',
  timeSec: 3,
  label: 'Turn',
  ...stamps,
  ...extra,
});
const rawKeyFrame = (extra: Record<string, unknown> = {}) => ({
  id: 'k1',
  projectId: 'p1',
  sourceId: 's1',
  timeSec: 3,
  origin: 'manual',
  ...stamps,
  ...extra,
});
const rawSession = (extra: Record<string, unknown> = {}) => ({
  id: 'ses1',
  projectId: 'p1',
  sourceId: 's1',
  startedAt: T0,
  endedAt: T0 + 60_000,
  activeSec: 30,
  mode: 'watch',
  loopsCompleted: 1,
  rateSeconds: { '1': 30 },
  sections: { sec1: { loops: 1, activeSec: 30, maxRate: 1 } },
  ...stamps,
  ...extra,
});
const rawCollection = (extra: Record<string, unknown> = {}) => ({ id: 'c1', name: 'Favourites', projectIds: ['p1'], ...stamps, ...extra });

function backupText(stores: Partial<Record<SyncedStoreName, unknown[]>>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: DB_VERSION,
    exportedAt: T0,
    app: 'Two-Eight',
    stores,
    ...extra,
  });
}

function emptyStores(): BackupStores {
  return Object.fromEntries(SYNCED_STORE_NAMES.map((name) => [name, []])) as unknown as BackupStores;
}

function documentWith(stores: Partial<BackupStores>): BackupDocument {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: DB_VERSION,
    exportedAt: T0,
    app: 'Two-Eight',
    stores: { ...emptyStores(), ...stores },
  };
}

function expectBackupError(run: () => unknown, code: BackupError['code']): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(BackupError);
  expect((caught as BackupError).code).toBe(code);
}

/** A small but complete library, including a tombstone and one local video whose bytes are on this device. */
async function seedLibrary() {
  const project = await createProject({ title: 'Hype Boy', artist: 'NewJeans' });
  const yt = await addSource({
    projectId: project.id,
    kind: 'youtube',
    role: 'mirrored',
    title: 'Mirrored',
    youtubeId: 'dQw4w9WgXcQ',
    thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  });
  const stored = await saveBlob('blob-local-1', new Blob(['bytes'], { type: 'video/mp4' }));
  const local = await addSource({
    projectId: project.id,
    kind: 'local',
    role: 'reference',
    title: 'ref.mp4',
    storage: stored.location,
    blobKey: 'blob-local-1',
  });
  const on = { projectId: project.id, sourceId: local.id };
  await addSection({ ...on, name: 'Chorus', startSec: 10, endSec: 20 });
  const doomed = await addSection({ ...on, name: 'Cut', startSec: 30, endSec: 40 });
  await deleteSections([doomed.id]);
  await addBookmark({ ...on, timeSec: 4, label: 'Spin' });
  await addKeyFrame({ ...on, timeSec: 5, origin: 'manual', thumb: 'data:image/jpeg;base64,/9j/AA==' });
  await saveBeatGrid({ ...on, segments: [{ startSec: 0.25, bpm: 100 }], countsPerPhrase: 8, countOffset: 0, pickupCounts: 0, origin: 'manual' });
  await saveSession({ ...rawSession(), id: 'ses-1', projectId: project.id, sourceId: local.id } as never);
  const collection = await createCollection('Girl groups');
  await toggleInCollection(collection.id, project.id);
  return { project, yt, local };
}

async function snapshot(): Promise<BackupStores> {
  const out = emptyStores();
  for (const name of SYNCED_STORE_NAMES) (out as Record<string, unknown[]>)[name] = await listAllRecords(name);
  return out;
}

/* ------------------------------------------------------------------ */
/* Create / parse / restore                                            */
/* ------------------------------------------------------------------ */

describe('createBackup → parseBackup', () => {
  it('exports every synced record, tombstones included, with sanitised settings', async () => {
    await seedLibrary();
    const settings: Settings = { ...DEFAULT_SETTINGS, theme: 'light', dailyGoalMin: 20 };
    const backup = await createBackup(settings);
    expect(backup).toMatchObject({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      schemaVersion: DB_VERSION,
      exportedAt: T0,
      app: 'Two-Eight',
    });
    expect(backup.settings).toEqual(settings);
    expect(backup.stores).toEqual(await snapshot());
    expect(backup.stores.sections.filter((s) => s.deletedAt)).toHaveLength(1);
    expect((await createBackup()).settings).toBeUndefined();
    expect(backupFileName(backup.exportedAt)).toMatch(/^two-eight-backup-\d{8}-\d{4}\.json$/);
  });

  it('round-trips through JSON without losing or rejecting anything', async () => {
    await seedLibrary();
    const backup = await createBackup({ ...DEFAULT_SETTINGS, language: 'ko' });
    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.rejected).toEqual([]);
    expect(parsed.document.stores).toEqual(backup.stores);
    expect(parsed.document.settings).toEqual(backup.settings);
    expect(parsed.document).toMatchObject({ format: BACKUP_FORMAT, version: BACKUP_VERSION, schemaVersion: DB_VERSION, exportedAt: T0 });
    expect(parsed.counts).toEqual({
      projects: 1,
      sources: 2,
      sections: 1, // the tombstone is carried but not counted
      beatGrids: 1,
      bookmarks: 1,
      keyframes: 1,
      sessions: 1,
      collections: 1,
    });
  });

  it('restores onto an erased device exactly, marking local videos for re-linking', async () => {
    const { local, yt } = await seedLibrary();
    const backup = await createBackup();
    const text = JSON.stringify(backup);
    await eraseAllLocalData();
    expect(await loadBlob(local.storage, local.blobKey)).toBeNull();

    const report = await restoreBackup(parseBackup(text).document, 'replace');
    const total = SYNCED_STORE_NAMES.reduce((sum, name) => sum + backup.stores[name].length, 0);
    expect(report).toEqual({ written: total, skippedOlder: 0, needsRelink: 1 });

    const restored = await snapshot();
    const expected = {
      ...backup.stores,
      sources: backup.stores.sources.map((s) => (s.id === local.id ? { ...s, storage: 'none' as const } : s)),
    };
    expect(restored).toEqual(expected);
    expect((await getRecord('sources', yt.id))?.storage).toBeUndefined();
  });

  it('keeps local videos playable when their bytes are still on the device', async () => {
    const { local } = await seedLibrary();
    const backup = await createBackup();
    // The backup claims OPFS, but the bytes are in IndexedDB here: the restore says where they really are.
    const claimed = {
      ...backup,
      stores: { ...backup.stores, sources: backup.stores.sources.map((s) => (s.id === local.id ? { ...s, storage: 'opfs' as const } : s)) },
    };
    const report = await restoreBackup(claimed, 'replace');
    expect(report.needsRelink).toBe(0);
    expect((await getRecord('sources', local.id))?.storage).toBe('idb');
    expect(await (await loadBlob('idb', local.blobKey))?.text()).toBe('bytes');
  });
});

describe('restoreBackup', () => {
  const project = (id: string, title: string, updatedAt: number, extra: Partial<Project> = {}): Project => ({
    ...(rawProject({ id, title, updatedAt }) as unknown as Project),
    ...extra,
  });

  it('merge: newer local records win, older ones are overwritten, tombstones propagate, new ones are added', async () => {
    await putRecords(
      'projects',
      [
        project('newer-here', 'Local newer', T0 + 10),
        project('older-here', 'Local older', T0),
        project('tie', 'Local tie', T0 + 7),
        project('local-only', 'Only here', T0),
      ],
      { preserveTimestamps: true },
    );
    await putRecord('sections', rawSection({ id: 'sec-live', projectId: 'older-here' }) as never, { preserveTimestamps: true });

    const document = documentWith({
      projects: [
        project('newer-here', 'Backup older', T0 + 5),
        project('older-here', 'Backup newer', T0 + 20),
        project('tie', 'Backup tie', T0 + 7),
        project('backup-only', 'Only in backup', T0 + 1),
      ],
      sections: [{ id: 'sec-live', projectId: 'older-here', sourceId: 's1', createdAt: T0, updatedAt: T0 + 30, deletedAt: T0 + 30 } as never],
    });

    const events: Array<readonly StoreName[]> = [];
    const off = subscribeToChanges((stores) => events.push(stores));
    const report = await restoreBackup(document, 'merge');
    off();

    expect(report).toEqual({ written: 3, skippedOlder: 2, needsRelink: 0 });
    expect((await getRecord('projects', 'newer-here'))?.title).toBe('Local newer');
    expect((await getRecord('projects', 'older-here'))?.title).toBe('Backup newer');
    expect((await getRecord('projects', 'tie'))?.title).toBe('Local tie');
    expect((await getRecord('projects', 'local-only'))?.title).toBe('Only here');
    expect((await getRecord('projects', 'backup-only'))?.title).toBe('Only in backup');
    expect(await getRecord('sections', 'sec-live')).toBeUndefined();
    expect((await listAllRecords('sections'))[0]?.deletedAt).toBe(T0 + 30);
    expect(events).toEqual([SYNCED_STORE_NAMES]);
  });

  it('replace: wipes user records first and loads the backup exactly', async () => {
    await putRecords('projects', [project('local-only', 'Only here', T0 + 99), project('shared', 'Local newer', T0 + 99)], {
      preserveTimestamps: true,
    });
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'waveform', version: 1, data: [] });
    const report = await restoreBackup(documentWith({ projects: [project('shared', 'From backup', T0)] }), 'replace');
    expect(report).toEqual({ written: 1, skippedOlder: 0, needsRelink: 0 });
    expect((await listAllRecords('projects')).map((p) => [p.id, p.title])).toEqual([['shared', 'From backup']]);
  });

  it('counts only live local/recording sources whose bytes are missing as needing a re-link', async () => {
    await saveBlob('here', new Blob(['x']));
    const source = (id: string, extra: Partial<SourceRecord>) => ({ ...(rawSource({ id }) as unknown as SourceRecord), ...extra });
    const document = documentWith({
      sources: [
        source('local-present', { kind: 'local', youtubeId: undefined, storage: 'opfs', blobKey: 'here' }),
        source('local-missing', { kind: 'local', youtubeId: undefined, storage: 'idb', blobKey: 'gone' }),
        source('recording-no-key', { kind: 'recording', youtubeId: undefined, storage: 'idb' }),
        source('youtube', {}),
        source('cloud', { kind: 'cloud', youtubeId: undefined, storage: 'none', cloudPath: 'u/x' }),
        { id: 'deleted-local', projectId: 'p1', createdAt: T0, updatedAt: T0, deletedAt: T0 } as SourceRecord,
      ],
    });
    const report = await restoreBackup(document, 'merge');
    expect(report.needsRelink).toBe(2);
    expect((await getRecord('sources', 'local-present'))?.storage).toBe('idb');
    expect((await getRecord('sources', 'local-missing'))?.storage).toBe('none');
    expect((await getRecord('sources', 'recording-no-key'))?.storage).toBe('none');
    expect((await getRecord('sources', 'cloud'))?.storage).toBe('none');
    expect((await getRecord('sources', 'youtube'))?.storage).toBeUndefined();
  });
});

describe('eraseAllLocalData', () => {
  it('empties every store, media included, and tells listeners', async () => {
    await seedLibrary();
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'pose', version: 1, data: [] });
    await setMeta('sync-cursor', 12);
    const db = await getDB();
    expect(await db.count('blobs')).toBe(1);

    const events: Array<readonly StoreName[]> = [];
    const off = subscribeToChanges((stores) => events.push(stores));
    await eraseAllLocalData();
    off();

    for (const name of Array.from(db.objectStoreNames)) expect(await db.count(name)).toBe(0);
    expect([...(events[0] ?? [])].sort()).toEqual(Array.from(db.objectStoreNames).sort());
  });
});

/* ------------------------------------------------------------------ */
/* Reading untrusted files                                             */
/* ------------------------------------------------------------------ */

describe('parseBackup errors', () => {
  it('not-json', () => {
    expectBackupError(() => parseBackup('{ "format": '), 'not-json');
    expectBackupError(() => parseBackup(''), 'not-json');
  });

  it('not-a-backup', () => {
    for (const text of ['null', '[]', '"two-eight-backup"', '42', '{}', '{"format":"other","version":2}']) {
      expectBackupError(() => parseBackup(text), 'not-a-backup');
    }
    for (const version of [undefined, 0, -1, 1.5, '2', null]) {
      expectBackupError(() => parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version, stores: {} })), 'not-a-backup');
    }
  });

  it('newer-version', () => {
    expectBackupError(() => parseBackup(backupText({}, { version: BACKUP_VERSION + 1 })), 'newer-version');
  });

  it('too-large', () => {
    expectBackupError(() => parseBackup(' '.repeat(MAX_BACKUP_BYTES + 1)), 'too-large');
  });

  it('accepts a document with missing or malformed store lists as empty', () => {
    const parsed = parseBackup(backupText({ projects: 'nope' as never }, { stores: { projects: 'nope', sources: null } }));
    expect(parsed.rejected).toEqual([]);
    expect(Object.values(parsed.counts).every((n) => n === 0)).toBe(true);
    expect(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 2 })).document.stores.projects).toEqual([]);
  });
});

describe('v1 → v2 backup migration', () => {
  const v1 = {
    format: BACKUP_FORMAT,
    version: 1,
    exportedAt: T0,
    stores: {
      // v1 projects had no tags/notes/favorite; v1 had no keyframes store.
      projects: [{ id: 'p1', title: 'Old', status: 'learning', ...stamps }],
      sources: [rawSource()],
      sections: [rawSection()],
    },
  };

  it('fills the fields v1 did not have and upgrades the document', () => {
    const parsed = parseBackup(JSON.stringify(v1));
    expect(parsed.rejected).toEqual([]);
    expect(parsed.document.version).toBe(BACKUP_VERSION);
    expect(parsed.document.schemaVersion).toBe(1);
    expect(parsed.document.stores.projects).toEqual([
      { id: 'p1', title: 'Old', status: 'learning', tags: [], notes: '', favorite: false, ...stamps },
    ]);
    expect(parsed.document.stores.keyframes).toEqual([]);
    expect(parsed.counts).toMatchObject({ projects: 1, sources: 1, sections: 1, keyframes: 0 });
  });

  it('keeps v1 values that are present and repairs ones of the wrong type', () => {
    const doc = {
      ...v1,
      stores: { projects: [{ id: 'p1', title: 'Old', status: 'new', tags: ['a'], notes: 7, favorite: true, ...stamps }] },
    };
    expect(parseBackup(JSON.stringify(doc)).document.stores.projects[0]).toMatchObject({ tags: ['a'], notes: '', favorite: true });
  });

  it('does not apply v1 repairs to a v2 document', () => {
    const parsed = parseBackup(backupText({ projects: v1.stores.projects }));
    expect(parsed.document.stores.projects).toEqual([]);
    expect(parsed.rejected).toEqual([{ store: 'projects', reason: 'tags' }]);
  });
});

describe('record validation', () => {
  const tooLong = (n: number) => 'x'.repeat(n);
  const cases: Array<[SyncedStoreName, string, Record<string, unknown> | unknown, string]> = [
    // Shape and identity
    ['projects', 'null', null, 'not an object'],
    ['projects', 'string', 'p1', 'not an object'],
    ['projects', 'array', [rawProject()], 'not an object'],
    ['projects', 'missing id', rawProject({ id: undefined }), 'id'],
    ['projects', 'empty id', rawProject({ id: '' }), 'id'],
    ['projects', 'numeric id', rawProject({ id: 42 }), 'id'],
    ['projects', 'id with spaces', rawProject({ id: 'a b' }), 'id'],
    ['projects', 'path-like id', rawProject({ id: '../../etc/passwd' }), 'id'],
    ['projects', 'markup id', rawProject({ id: '<img src=x>' }), 'id'],
    ['projects', 'over-long id', rawProject({ id: tooLong(129) }), 'id'],
    ['projects', 'NaN createdAt', rawProject({ createdAt: Number.NaN }), 'createdAt'],
    ['projects', 'Infinity createdAt', rawProject({ createdAt: Number.POSITIVE_INFINITY }), 'createdAt'],
    ['projects', 'negative createdAt', rawProject({ createdAt: -1 }), 'createdAt'],
    ['projects', 'string createdAt', rawProject({ createdAt: '2024-01-01' }), 'createdAt'],
    ['projects', 'missing updatedAt', rawProject({ updatedAt: undefined }), 'updatedAt'],
    ['projects', 'negative deletedAt', rawProject({ deletedAt: -5 }), 'deletedAt'],
    // Projects
    ['projects', 'numeric title', rawProject({ title: 42 }), 'title'],
    ['projects', 'empty title', rawProject({ title: '' }), 'title'],
    ['projects', 'absurd title', rawProject({ title: tooLong(301) }), 'title'],
    ['projects', 'absurd artist', rawProject({ artist: tooLong(301) }), 'artist'],
    ['projects', 'difficulty 6', rawProject({ difficulty: 6 }), 'difficulty'],
    ['projects', 'string difficulty', rawProject({ difficulty: '3' }), 'difficulty'],
    ['projects', 'tags not an array', rawProject({ tags: 'k-pop' }), 'tags'],
    ['projects', 'numeric tag', rawProject({ tags: [1] }), 'tags'],
    ['projects', 'too many tags', rawProject({ tags: Array.from({ length: 65 }, (_, i) => `t${i}`) }), 'tags'],
    ['projects', 'over-long tag', rawProject({ tags: [tooLong(65)] }), 'tags'],
    ['projects', 'unknown status', rawProject({ status: 'done' }), 'status'],
    ['projects', 'string favorite', rawProject({ favorite: 'yes' }), 'favorite'],
    ['projects', 'absurd notes', rawProject({ notes: tooLong(20_001) }), 'notes'],
    ['projects', 'bad primarySourceId', rawProject({ primarySourceId: 'a b' }), 'primarySourceId'],
    ['projects', 'javascript: thumbnail', rawProject({ thumbnail: 'javascript:alert(1)' }), 'thumbnail'],
    ['projects', 'http thumbnail', rawProject({ thumbnail: 'http://evil.example/x.jpg' }), 'thumbnail'],
    ['projects', 'https thumbnail elsewhere', rawProject({ thumbnail: 'https://evil.example/x.jpg' }), 'thumbnail'],
    ['projects', 'look-alike ytimg host', rawProject({ thumbnail: 'https://i.ytimg.com.evil.example/x.jpg' }), 'thumbnail'],
    ['projects', 'plain-http ytimg', rawProject({ thumbnail: 'http://i.ytimg.com/vi/x/hqdefault.jpg' }), 'thumbnail'],
    ['projects', 'SVG data URL', rawProject({ thumbnail: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }), 'thumbnail'],
    ['projects', 'HTML data URL', rawProject({ thumbnail: 'data:text/html;base64,PGgxPmhpPC9oMT4=' }), 'thumbnail'],
    ['projects', 'non-base64 data URL', rawProject({ thumbnail: 'data:image/png,<svg onload=alert(1)>' }), 'thumbnail'],
    ['projects', 'string demo', rawProject({ demo: 'true' }), 'demo'],
    // Sources
    ['sources', 'missing projectId', rawSource({ projectId: undefined }), 'projectId'],
    ['sources', 'unknown kind', rawSource({ kind: 'vimeo' }), 'kind'],
    ['sources', 'unknown role', rawSource({ role: 'boss' }), 'role'],
    ['sources', 'absurd title', rawSource({ title: tooLong(301) }), 'title'],
    ['sources', 'youtube without id', rawSource({ youtubeId: undefined }), 'youtubeId'],
    ['sources', 'short youtube id', rawSource({ youtubeId: 'abc' }), 'youtubeId'],
    ['sources', 'markup in youtube id', rawSource({ youtubeId: 'abc<def>ghi' }), 'youtubeId'],
    ['sources', 'unknown storage', rawSource({ storage: 's3' }), 'storage'],
    ['sources', 'path-like blobKey', rawSource({ blobKey: '../../secret' }), 'blobKey'],
    ['sources', 'negative size', rawSource({ sizeBytes: -1 }), 'sizeBytes'],
    ['sources', 'negative duration', rawSource({ durationSec: -1 }), 'durationSec'],
    ['sources', 'absurd duration', rawSource({ durationSec: 1e9 }), 'durationSec'],
    ['sources', 'NaN width', rawSource({ width: Number.NaN }), 'dimensions'],
    ['sources', 'string hasAudio', rawSource({ hasAudio: 'yes' }), 'hasAudio'],
    ['sources', 'foreign thumbnailUrl', rawSource({ thumbnailUrl: 'https://evil.example/a.jpg' }), 'thumbnailUrl'],
    ['sources', 'bad align origin', rawSource({ alignOrigin: 'magic' }), 'alignOrigin'],
    ['sources', 'view not an object', rawSource({ view: 'mirror' }), 'view'],
    ['sources', 'view with string mirror', rawSource({ view: { mirror: 'no', zoom: 1, panX: 0, panY: 0, rotation: 0, fit: 'fit' } }), 'view'],
    ['sources', 'view rotation 45', rawSource({ view: { mirror: false, zoom: 1, panX: 0, panY: 0, rotation: 45, fit: 'fit' } }), 'view.rotation'],
    ['sources', 'view fit stretch', rawSource({ view: { mirror: false, zoom: 1, panX: 0, panY: 0, rotation: 0, fit: 'stretch' } }), 'view.fit'],
    // Sections
    ['sections', 'missing parent', rawSection({ sourceId: undefined }), 'parent'],
    ['sections', 'absurd name', rawSection({ name: tooLong(201) }), 'name'],
    ['sections', 'unknown kind', rawSection({ kind: 'solo' }), 'kind'],
    ['sections', 'end before start', rawSection({ startSec: 10, endSec: 9.99 }), 'range'],
    ['sections', 'negative start', rawSection({ startSec: -1 }), 'range'],
    ['sections', 'NaN start', rawSection({ startSec: Number.NaN }), 'range'],
    ['sections', 'Infinity end', rawSection({ endSec: Number.POSITIVE_INFINITY }), 'range'],
    ['sections', 'end beyond a day', rawSection({ endSec: 86_401 }), 'range'],
    ['sections', 'unknown colour', rawSection({ color: 'red' }), 'color'],
    ['sections', 'colour "constructor"', rawSection({ color: 'constructor' }), 'color'],
    ['sections', 'colour "toString"', rawSection({ color: 'toString' }), 'color'],
    ['sections', 'colour "__proto__"', rawSection({ color: '__proto__' }), 'color'],
    ['sections', 'zero default rate', rawSection({ defaultRate: 0 }), 'defaultRate'],
    ['sections', 'absurd default rate', rawSection({ defaultRate: 5 }), 'defaultRate'],
    ['sections', 'confidence 0', rawSection({ selfConfidence: 0 }), 'selfConfidence'],
    ['sections', 'string completed', rawSection({ completed: 'yes' }), 'completed'],
    ['sections', 'unknown origin', rawSection({ origin: 'ai' }), 'origin'],
    // Beat grids
    ['beatGrids', 'no segments', rawGrid({ segments: [] }), 'segments'],
    ['beatGrids', 'too many segments', rawGrid({ segments: Array.from({ length: 257 }, (_, i) => ({ startSec: i, bpm: 120 })) }), 'segments'],
    ['beatGrids', 'segment not an object', rawGrid({ segments: [120] }), 'segment'],
    ['beatGrids', 'bpm too low', rawGrid({ segments: [{ startSec: 0, bpm: 10 }] }), 'segment.bpm'],
    ['beatGrids', 'bpm too high', rawGrid({ segments: [{ startSec: 0, bpm: 500 }] }), 'segment.bpm'],
    ['beatGrids', 'unordered segments', rawGrid({ segments: [{ startSec: 5, bpm: 120 }, { startSec: 5, bpm: 90 }] }), 'segment.order'],
    ['beatGrids', 'zero counts per phrase', rawGrid({ countsPerPhrase: 0 }), 'countsPerPhrase'],
    ['beatGrids', 'string offset', rawGrid({ countOffset: '1' }), 'offsets'],
    ['beatGrids', 'unknown origin', rawGrid({ origin: 'guess' }), 'origin'],
    ['beatGrids', 'confidence above 1', rawGrid({ confidence: 1.5 }), 'confidence'],
    // Bookmarks / key frames
    ['bookmarks', 'negative time', rawBookmark({ timeSec: -1 }), 'timeSec'],
    ['bookmarks', 'absurd label', rawBookmark({ label: tooLong(201) }), 'label'],
    ['keyframes', 'Infinity time', rawKeyFrame({ timeSec: Number.POSITIVE_INFINITY }), 'timeSec'],
    ['keyframes', 'unknown origin', rawKeyFrame({ origin: 'magic' }), 'origin'],
    ['keyframes', 'javascript: thumb', rawKeyFrame({ thumb: 'javascript:alert(1)' }), 'thumb'],
    // Sessions
    ['sessions', 'ends before it starts', rawSession({ endedAt: T0 - 1 }), 'time'],
    ['sessions', 'negative active time', rawSession({ activeSec: -1 }), 'activeSec'],
    ['sessions', 'active longer than it lasted', rawSession({ activeSec: 7_200 }), 'activeSec>duration'],
    ['sessions', 'unknown mode', rawSession({ mode: 'party' }), 'mode'],
    ['sessions', 'negative loops', rawSession({ loopsCompleted: -1 }), 'loopsCompleted'],
    ['sessions', 'negative rate seconds', rawSession({ rateSeconds: { '1': -3 } }), 'rateSeconds'],
    ['sessions', 'rate seconds not an object', rawSession({ rateSeconds: [30] }), 'rateSeconds'],
    ['sessions', 'bad section stat', rawSession({ sections: { a: { loops: 'x', activeSec: 1, maxRate: 1 } } }), 'sections.stat'],
    ['sessions', 'absurd note', rawSession({ note: tooLong(5_001) }), 'note'],
    // Collections
    ['collections', 'numeric name', rawCollection({ name: 42 }), 'name'],
    ['collections', 'bad member id', rawCollection({ projectIds: ['p1', 'a b'] }), 'projectIds'],
    ['collections', 'member ids not an array', rawCollection({ projectIds: 'p1' }), 'projectIds'],
  ];

  it.each(cases)('%s: rejects %s', (store, _label, input, reason) => {
    expect(validateRecord(store, input)).toEqual({ ok: false, reason });
  });

  it('accepts every valid fixture', () => {
    expect(validateRecord('projects', rawProject()).ok).toBe(true);
    expect(validateRecord('sources', rawSource()).ok).toBe(true);
    expect(validateRecord('sections', rawSection()).ok).toBe(true);
    expect(validateRecord('beatGrids', rawGrid()).ok).toBe(true);
    expect(validateRecord('bookmarks', rawBookmark()).ok).toBe(true);
    expect(validateRecord('keyframes', rawKeyFrame()).ok).toBe(true);
    expect(validateRecord('sessions', rawSession()).ok).toBe(true);
    expect(validateRecord('collections', rawCollection()).ok).toBe(true);
    expect(validateRecord('sources', rawSource({ kind: 'local', youtubeId: undefined, hasAudio: null })).ok).toBe(true);
  });

  it('drops unknown fields from valid records', () => {
    const result = validateRecord('projects', rawProject({ evil: '<script>', isAdmin: true }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual(rawProject());
      expect('evil' in result.value).toBe(false);
    }
  });

  it('reduces tombstones to identity, timestamps and valid parent ids', () => {
    const result = validateRecord('sections', {
      id: 'sec1',
      projectId: 'p1',
      sourceId: 'not valid!',
      name: 42,
      color: 'javascript:',
      createdAt: T0,
      updatedAt: T0 + 1,
      deletedAt: T0 + 1,
    });
    expect(result).toEqual({ ok: true, value: { id: 'sec1', projectId: 'p1', createdAt: T0, updatedAt: T0 + 1, deletedAt: T0 + 1 } });
  });

  it('allows only inline JPEG/PNG/WebP data or https://i.ytimg.com as image references', () => {
    expect(isSafeImageRef('data:image/jpeg;base64,/9j/4AAQSkZJRg==')).toBe(true);
    expect(isSafeImageRef('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeImageRef('data:image/webp;base64,UklGRg==')).toBe(true);
    expect(isSafeImageRef('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')).toBe(true);
    expect(isSafeImageRef('data:image/gif;base64,R0lGOD==')).toBe(false);
    expect(isSafeImageRef('data:image/png;base64,iVBOR\nw0K')).toBe(false);
    expect(isSafeImageRef('blob:https://example.com/123')).toBe(false);
    expect(isSafeImageRef('//i.ytimg.com/vi/x/hqdefault.jpg')).toBe(false);
    expect(isSafeImageRef('')).toBe(false);
  });
});

describe('parseBackup with hostile content', () => {
  it('drops invalid and duplicate records, counts them per store and keeps the rest', () => {
    const parsed = parseBackup(
      backupText({
        projects: [rawProject(), rawProject({ id: 'p2', thumbnail: 'javascript:alert(1)' }), rawProject(), 'junk'],
        sections: [rawSection(), rawSection({ id: 'sec2', startSec: 1e400 }), rawSection({ id: 'sec3', color: 'constructor' })],
        sessions: [rawSession({ activeSec: 1e6 })],
      }),
    );
    expect(parsed.document.stores.projects.map((p) => p.id)).toEqual(['p1']);
    expect(parsed.document.stores.sections.map((s) => s.id)).toEqual(['sec1']);
    expect(parsed.document.stores.sessions).toEqual([]);
    expect(parsed.rejected).toEqual([
      { store: 'projects', reason: 'thumbnail' },
      { store: 'projects', reason: 'duplicate id' },
      { store: 'projects', reason: 'not an object' },
      { store: 'sections', reason: 'range' },
      { store: 'sections', reason: 'color' },
      { store: 'sessions', reason: 'activeSec' },
    ]);
    expect(parsed.counts).toMatchObject({ projects: 1, sections: 1, sessions: 0 });
  });

  it('cannot pollute prototypes through __proto__ keys, and does not let them through', async () => {
    const text = `{
      "format": "two-eight-backup", "version": 2, "__proto__": { "polluted": "document" },
      "stores": {
        "__proto__": { "projects": [] },
        "projects": [{ "__proto__": { "polluted": "record", "isAdmin": true }, "id": "p1", "title": "P", "tags": [],
                        "status": "new", "favorite": false, "notes": "", "createdAt": ${T0}, "updatedAt": ${T0} }]
      },
      "settings": { "__proto__": { "theme": "light", "polluted": "settings" },
                    "dismissed": { "__proto__": true, "tip": true } }
    }`;
    const parsed = parseBackup(text);
    const record = parsed.document.stores.projects[0];
    expect(record).toBeDefined();
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
    expect(Object.keys(record ?? {})).not.toContain('__proto__');
    expect((record as unknown as Record<string, unknown>).isAdmin).toBeUndefined();
    expect(parsed.document.settings?.theme).toBe('system');
    expect(parsed.document.settings?.dismissed).toEqual({ tip: true });
    expect(Object.getPrototypeOf(parsed.document.settings?.dismissed)).toBe(Object.prototype);

    await restoreBackup(parsed.document, 'replace');
    const stored = await getRecord('projects', 'p1');
    expect((stored as unknown as Record<string, unknown>).isAdmin).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });

  it('sanitises settings embedded in the backup, and ignores non-object settings', () => {
    const parsed = parseBackup(backupText({}, { settings: { theme: 'neon', dailyGoalMin: 99_999, cloudSyncEnabled: 'yes' } }));
    expect(parsed.document.settings).toMatchObject({ theme: 'system', dailyGoalMin: 600, cloudSyncEnabled: false });
    expect(parseBackup(backupText({}, { settings: null })).document.settings).toBeUndefined();
    expect(parseBackup(backupText({}, { settings: 'dark' })).document.settings).toBeUndefined();
  });
});

describe('sanitizeSettings', () => {
  it('never throws and falls back to the defaults for garbage', () => {
    for (const garbage of [{}, null, undefined, 42, 'settings', [], true]) {
      expect(sanitizeSettings(garbage as never)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('keeps valid values', () => {
    const valid: Settings = {
      language: 'ko',
      theme: 'light',
      motion: 'reduce',
      profile: 'advanced',
      dailyGoalMin: 20,
      weeklyGoalMin: 120,
      keepAwake: false,
      defaultRate: 0.75,
      preservePitch: false,
      countInBeats: 8,
      metronome: true,
      metronomeVolume: 0.3,
      spokenCount: true,
      restBetweenLoopsSec: 2.5,
      camera: { deviceId: 'cam-1', facing: 'environment', mirrorPreview: false, recordAudio: true },
      voiceCommandsConsent: true,
      cloudSyncEnabled: true,
      dismissed: { 'tip.loop': true },
      updatedAt: T0,
    };
    expect(sanitizeSettings(valid)).toEqual(valid);
    expect(sanitizeSettings({ ...valid, countInBeats: 0 }).countInBeats).toBe(0);
  });

  it('replaces wrong types and unknown enum values with the default', () => {
    const repaired = sanitizeSettings({
      language: 'fr',
      theme: 'neon',
      motion: 'fast',
      profile: 'ultra',
      dailyGoalMin: '30',
      weeklyGoalMin: Number.NaN,
      keepAwake: 'yes',
      defaultRate: Number.POSITIVE_INFINITY,
      preservePitch: 1,
      countInBeats: 3,
      metronome: 'on',
      metronomeVolume: null,
      spokenCount: 'true',
      restBetweenLoopsSec: '2',
      camera: 'front',
      voiceCommandsConsent: 1,
      cloudSyncEnabled: 'true',
      dismissed: 'all',
      updatedAt: 'now',
      evil: true,
    } as never);
    expect(repaired).toEqual(DEFAULT_SETTINGS);
    expect('evil' in repaired).toBe(false);
    expect(sanitizeSettings({ countInBeats: '8' } as never).countInBeats).toBe(DEFAULT_SETTINGS.countInBeats);
  });

  it('clamps out-of-range numbers', () => {
    const high = sanitizeSettings({
      dailyGoalMin: 10_000,
      weeklyGoalMin: 1e9,
      defaultRate: 9,
      metronomeVolume: 7,
      restBetweenLoopsSec: 600,
      updatedAt: Number.MAX_VALUE,
    });
    expect(high).toMatchObject({
      dailyGoalMin: 600,
      weeklyGoalMin: 4200,
      defaultRate: 2,
      metronomeVolume: 1,
      restBetweenLoopsSec: 60,
      updatedAt: Number.MAX_SAFE_INTEGER,
    });
    const low = sanitizeSettings({ dailyGoalMin: -5, weeklyGoalMin: -1, defaultRate: 0.1, metronomeVolume: -1, restBetweenLoopsSec: -2, updatedAt: -10 });
    expect(low).toMatchObject({ dailyGoalMin: 0, weeklyGoalMin: 0, defaultRate: 0.25, metronomeVolume: 0, restBetweenLoopsSec: 0, updatedAt: 0 });
    expect(sanitizeSettings({ dailyGoalMin: 12.6 }).dailyGoalMin).toBe(13);
  });

  it('repairs the camera block field by field', () => {
    expect(sanitizeSettings({ camera: null as never }).camera).toEqual(DEFAULT_SETTINGS.camera);
    const camera = sanitizeSettings({
      camera: { deviceId: 'x'.repeat(257), facing: 'side', mirrorPreview: 'no', recordAudio: true } as never,
    }).camera;
    expect(camera).toEqual({ deviceId: undefined, facing: 'user', mirrorPreview: true, recordAudio: true });
    expect(sanitizeSettings({ camera: { deviceId: 5 } as never }).camera.deviceId).toBeUndefined();
  });

  it('keeps only true flags with short keys in dismissed', () => {
    const dismissed = sanitizeSettings({
      dismissed: { ok: true, stringy: 'true', off: false, [`k${'x'.repeat(64)}`]: true } as never,
    }).dismissed;
    expect(dismissed).toEqual({ ok: true });
  });
});
