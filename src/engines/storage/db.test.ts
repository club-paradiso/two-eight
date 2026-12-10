import { deleteDB, type IDBPDatabase } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisRecord, Project, Section, SourceRecord } from '@/lib/types';
import {
  DB_NAME,
  DB_VERSION,
  MIGRATIONS,
  StorageUnavailableError,
  analysisId,
  closeDatabaseForTests,
  deleteAnalysesForSource,
  emitChange,
  getAnalysis,
  getDB,
  getMeta,
  getRecord,
  hardDelete,
  isQuotaError,
  listAllRecords,
  listByIndex,
  listRecords,
  openDatabase,
  patchRecord,
  purgeTombstones,
  putAnalysis,
  putRecord,
  putRecords,
  setMeta,
  softDelete,
  subscribeToChanges,
  type StoreName,
} from './db';

const T0 = 1_700_000_000_000;
const DAY = 86_400_000;

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  title: `Project ${id}`,
  tags: [],
  status: 'new',
  favorite: false,
  notes: '',
  createdAt: T0,
  updatedAt: T0,
  ...extra,
});

const source = (id: string, projectId: string, extra: Partial<SourceRecord> = {}): SourceRecord => ({
  id,
  projectId,
  kind: 'local',
  role: 'reference',
  title: `${id}.mp4`,
  createdAt: T0,
  updatedAt: T0,
  ...extra,
});

const section = (id: string, projectId: string, sourceId: string, extra: Partial<Section> = {}): Section => ({
  id,
  projectId,
  sourceId,
  name: `Section ${id}`,
  kind: 'chorus',
  startSec: 1,
  endSec: 9,
  color: 'lime',
  origin: 'manual',
  createdAt: T0,
  updatedAt: T0,
  ...extra,
});

const ALL_STORES = [
  'analyses',
  'beatGrids',
  'blobs',
  'bookmarks',
  'collections',
  'keyframes',
  'meta',
  'projects',
  'sections',
  'sessions',
  'sources',
];

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await deleteDB(DB_NAME);
}

function uniqueName(label: string): string {
  return `two-eight-test-${label}-${Math.random().toString(36).slice(2)}`;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0 + 1_000);
  await resetDatabase();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await resetDatabase();
});

describe('schema', () => {
  it('has exactly one migration per schema version', () => {
    expect(MIGRATIONS).toHaveLength(DB_VERSION);
  });

  it('creates every store, key path and index on a fresh database', async () => {
    const db = await getDB();
    expect(db.name).toBe(DB_NAME);
    expect(db.version).toBe(DB_VERSION);
    expect(Array.from(db.objectStoreNames).sort()).toEqual(ALL_STORES);

    const tx = db.transaction(db.objectStoreNames, 'readonly');
    const indexes = (name: StoreName) => Array.from(tx.objectStore(name).indexNames).sort();
    expect(indexes('projects')).toEqual(['status', 'updatedAt']);
    expect(indexes('sources')).toEqual(['projectId']);
    expect(indexes('sections')).toEqual(['projectId', 'sourceId']);
    expect(indexes('beatGrids')).toEqual(['projectId']);
    expect(indexes('bookmarks')).toEqual(['projectId', 'sourceId']);
    expect(indexes('keyframes')).toEqual(['projectId', 'sourceId']);
    expect(indexes('sessions')).toEqual(['projectId', 'startedAt']);
    expect(indexes('collections')).toEqual([]);
    expect(indexes('analyses')).toEqual(['projectId', 'sourceId']);
    expect(indexes('blobs')).toEqual([]);
    expect(indexes('meta')).toEqual([]);
    expect(tx.objectStore('projects').keyPath).toBe('id');
    expect(tx.objectStore('blobs').keyPath).toBe('key');
    expect(tx.objectStore('meta').keyPath).toBe('key');
    await tx.done;
  });

  it('reuses one cached connection', async () => {
    const a = await getDB();
    const b = await getDB();
    expect(a).toBe(b);
  });

  it('rejects with StorageUnavailableError when IndexedDB does not exist', async () => {
    await closeDatabaseForTests();
    vi.stubGlobal('indexedDB', undefined);
    await expect(getDB()).rejects.toBeInstanceOf(StorageUnavailableError);
    await expect(getDB()).rejects.toMatchObject({ name: 'StorageUnavailableError' });
  });
});

describe('migration v1 → v2', () => {
  it('keeps every v1 record and adds the keyframes store and the analyses.projectId index', async () => {
    const name = uniqueName('migration');
    const v1 = await openDatabase(name, 1);
    expect(v1.version).toBe(1);
    expect(Array.from(v1.objectStoreNames)).not.toContain('keyframes');
    expect(Array.from(v1.transaction('analyses').store.indexNames)).toEqual(['sourceId']);

    const analysis: AnalysisRecord = {
      id: 's1:waveform',
      sourceId: 's1',
      projectId: 'p1',
      kind: 'waveform',
      version: 1,
      createdAt: T0,
      data: { peaks: [0.1, 0.5] },
    };
    await v1.put('projects', project('p1'));
    await v1.put('sources', source('s1', 'p1'));
    await v1.put('sections', section('sec1', 'p1', 's1'));
    await v1.put('analyses', analysis);
    await v1.put('meta', { key: 'settings-version', value: 7 });
    await v1.put('blobs', { key: 'b1', blob: new Blob(['abc']), sizeBytes: 3, createdAt: T0 });
    v1.close();

    const v2 = await openDatabase(name, 2);
    try {
      expect(v2.version).toBe(2);
      expect(await v2.get('projects', 'p1')).toEqual(project('p1'));
      expect(await v2.get('sources', 's1')).toEqual(source('s1', 'p1'));
      expect(await v2.get('sections', 'sec1')).toEqual(section('sec1', 'p1', 's1'));
      expect(await v2.get('meta', 'settings-version')).toEqual({ key: 'settings-version', value: 7 });
      const blob = await v2.get('blobs', 'b1');
      expect(await blob?.blob.text()).toBe('abc');

      expect(Array.from(v2.objectStoreNames)).toContain('keyframes');
      expect(Array.from(v2.transaction('keyframes').store.indexNames).sort()).toEqual(['projectId', 'sourceId']);
      expect(Array.from(v2.transaction('analyses').store.indexNames).sort()).toEqual(['projectId', 'sourceId']);
      // The new index is built over rows written before the upgrade.
      expect(await v2.getAllFromIndex('analyses', 'projectId', 'p1')).toEqual([analysis]);

      await v2.put('keyframes', {
        id: 'k1',
        projectId: 'p1',
        sourceId: 's1',
        timeSec: 3,
        origin: 'manual',
        createdAt: T0,
        updatedAt: T0,
      });
      expect(await v2.getAllKeysFromIndex('keyframes', 'sourceId', 's1')).toEqual(['k1']);
    } finally {
      v2.close();
      await deleteDB(name);
    }
  });

  it('lets another tab upgrade: the open connection closes itself and is reopened lazily', async () => {
    const first = await getDB();
    MIGRATIONS.push((db) => {
      (db as unknown as IDBPDatabase).createObjectStore('future-store');
    });
    try {
      // Would hang forever if the cached connection did not close on `versionchange`.
      const upgraded = await openDatabase(DB_NAME, DB_VERSION + 1);
      expect(upgraded.version).toBe(DB_VERSION + 1);
      expect(Array.from(upgraded.objectStoreNames)).toContain('future-store');
      upgraded.close();
      // The old connection is closed …
      await expect(first.get('projects', 'x')).rejects.toThrow();
      // … and forgotten: getDB opens a new connection (which now fails because the database is newer than this build).
      await expect(getDB()).rejects.toMatchObject({ name: 'VersionError' });
    } finally {
      MIGRATIONS.pop();
    }
  });
});

describe('record access', () => {
  it('putRecord stamps updatedAt with now() unless preserveTimestamps is set', async () => {
    const stamped = await putRecord('projects', project('p1'));
    expect(stamped.updatedAt).toBe(T0 + 1_000);
    expect(stamped.createdAt).toBe(T0);
    expect(await getRecord('projects', 'p1')).toEqual(stamped);

    const preserved = await putRecord('projects', project('p2', { updatedAt: T0 - 5 }), { preserveTimestamps: true });
    expect(preserved.updatedAt).toBe(T0 - 5);
    expect((await getRecord('projects', 'p2'))?.updatedAt).toBe(T0 - 5);
  });

  it('getRecord returns undefined for missing ids and tombstones', async () => {
    expect(await getRecord('projects', 'nope')).toBeUndefined();
    await putRecord('projects', project('dead', { deletedAt: T0 }), { preserveTimestamps: true });
    expect(await getRecord('projects', 'dead')).toBeUndefined();
  });

  it('listRecords hides tombstones; listAllRecords includes them', async () => {
    await putRecord('projects', project('live'));
    await putRecord('projects', project('dead', { deletedAt: T0 }));
    expect((await listRecords('projects')).map((p) => p.id)).toEqual(['live']);
    expect((await listAllRecords('projects')).map((p) => p.id).sort()).toEqual(['dead', 'live']);
  });

  it('listByIndex filters by parent id and hides tombstones', async () => {
    await putRecords('sections', [
      section('a', 'p1', 's1'),
      section('b', 'p1', 's2'),
      section('c', 'p2', 's3'),
      section('d', 'p1', 's1', { deletedAt: T0 }),
    ]);
    expect((await listByIndex('sections', 'projectId', 'p1')).map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect((await listByIndex('sections', 'sourceId', 's1')).map((s) => s.id)).toEqual(['a']);
    expect(await listByIndex('sections', 'sourceId', 'unknown')).toEqual([]);
  });

  it('putRecords writes a batch with one timestamp, or keeps timestamps when asked', async () => {
    await putRecords('projects', [project('a', { updatedAt: 1 }), project('b', { updatedAt: 2 })]);
    expect((await listRecords('projects')).map((p) => p.updatedAt)).toEqual([T0 + 1_000, T0 + 1_000]);
    await putRecords('projects', [project('c', { updatedAt: 3 })], { preserveTimestamps: true });
    expect((await getRecord('projects', 'c'))?.updatedAt).toBe(3);
  });

  it('patchRecord merges the change, keeps the id and bumps updatedAt', async () => {
    await putRecord('projects', project('p1', { notes: 'keep' }), { preserveTimestamps: true });
    vi.setSystemTime(T0 + 60_000);
    const patched = await patchRecord('projects', 'p1', { title: 'Renamed', id: 'hijack' });
    expect(patched).toMatchObject({ id: 'p1', title: 'Renamed', notes: 'keep', createdAt: T0, updatedAt: T0 + 60_000 });
    expect(await getRecord('projects', 'p1')).toEqual(patched);
    expect(await getRecord('projects', 'hijack')).toBeUndefined();
  });

  it('patchRecord does nothing for missing or deleted records', async () => {
    expect(await patchRecord('projects', 'missing', { title: 'x' })).toBeUndefined();
    expect(await listAllRecords('projects')).toEqual([]);
    await putRecord('projects', project('dead', { deletedAt: T0 }), { preserveTimestamps: true });
    expect(await patchRecord('projects', 'dead', { title: 'Zombie' })).toBeUndefined();
    const raw = await (await getDB()).get('projects', 'dead');
    expect(raw?.title).toBe('Project dead');
  });

  it('softDelete turns records into tombstones that keep identity, timestamps and parent ids only', async () => {
    await putRecord('sections', section('x', 'p1', 's1', { name: 'Chorus', createdAt: T0 - DAY }), { preserveTimestamps: true });
    await putRecord('projects', project('p1'), { preserveTimestamps: true });
    vi.setSystemTime(T0 + 5_000);
    await softDelete('sections', ['x', 'missing']);
    await softDelete('projects', ['p1']);

    const db = await getDB();
    expect(await db.get('sections', 'x')).toEqual({
      id: 'x',
      projectId: 'p1',
      sourceId: 's1',
      createdAt: T0 - DAY,
      updatedAt: T0 + 5_000,
      deletedAt: T0 + 5_000,
    });
    expect(await db.get('projects', 'p1')).toEqual({ id: 'p1', createdAt: T0, updatedAt: T0 + 5_000, deletedAt: T0 + 5_000 });
    // A missing id is skipped, not created as a tombstone.
    expect(await db.get('sections', 'missing')).toBeUndefined();
    // Raw index queries (sync) still find the tombstone; listByIndex hides it.
    expect(await db.getAllKeysFromIndex('sections', 'sourceId', 's1')).toEqual(['x']);
    expect(await listByIndex('sections', 'sourceId', 's1')).toEqual([]);
    expect(await getRecord('sections', 'x')).toBeUndefined();
  });

  it('hardDelete removes records completely', async () => {
    await putRecords('projects', [project('a'), project('b'), project('c')]);
    await hardDelete('projects', ['a', 'c', 'never-existed']);
    expect((await listAllRecords('projects')).map((p) => p.id)).toEqual(['b']);
  });

  it('purgeTombstones removes only tombstones older than the cutoff, in every synced store', async () => {
    vi.setSystemTime(T0 + 30 * DAY);
    await putRecords(
      'projects',
      [
        project('old-dead', { deletedAt: T0 }),
        project('fresh-dead', { deletedAt: T0 + 29 * DAY }),
        project('old-live', { updatedAt: T0 }),
      ],
      { preserveTimestamps: true },
    );
    await putRecords(
      'sections',
      [section('old-dead-section', 'p', 's', { deletedAt: T0 }), section('live-section', 'p', 's')],
      { preserveTimestamps: true },
    );
    await putRecords(
      'collections',
      [{ id: 'old-dead-collection', name: 'x', projectIds: [], createdAt: T0, updatedAt: T0, deletedAt: T0 + DAY }],
      { preserveTimestamps: true },
    );

    const removed = await purgeTombstones(7 * DAY);
    expect(removed).toBe(3);
    expect((await listAllRecords('projects')).map((p) => p.id).sort()).toEqual(['fresh-dead', 'old-live']);
    expect((await listAllRecords('sections')).map((s) => s.id)).toEqual(['live-section']);
    expect(await listAllRecords('collections')).toEqual([]);
    expect(await purgeTombstones(7 * DAY)).toBe(0);
  });
});

describe('analyses', () => {
  it('stores one record per source and kind, keyed `${sourceId}:${kind}`', async () => {
    expect(analysisId('s1', 'waveform')).toBe('s1:waveform');
    const saved = await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'waveform', version: 3, data: { peaks: [1, 2] } });
    expect(saved).toEqual({
      id: 's1:waveform',
      sourceId: 's1',
      projectId: 'p1',
      kind: 'waveform',
      version: 3,
      data: { peaks: [1, 2] },
      createdAt: T0 + 1_000,
    });
    expect(await getAnalysis('s1', 'waveform')).toEqual(saved);
    expect(await getAnalysis('s1', 'beats')).toBeUndefined();
    expect(await getAnalysis('s2', 'waveform')).toBeUndefined();

    const replaced = await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'waveform', version: 4, data: { peaks: [3] } });
    expect(await getAnalysis('s1', 'waveform')).toEqual(replaced);
    expect(await (await getDB()).count('analyses')).toBe(1);
  });

  it('treats a cached analysis of another algorithm version as missing', async () => {
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'beats', version: 2, data: [] });
    expect(await getAnalysis('s1', 'beats', 2)).toBeDefined();
    expect(await getAnalysis('s1', 'beats', 3)).toBeUndefined();
    expect(await getAnalysis('s1', 'beats', 1)).toBeUndefined();
  });

  it('deleteAnalysesForSource removes every kind for that source only', async () => {
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'waveform', version: 1, data: 1 });
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'pose', version: 1, data: 2 });
    await putAnalysis({ sourceId: 's2', projectId: 'p1', kind: 'waveform', version: 1, data: 3 });
    const events: Array<readonly StoreName[]> = [];
    const off = subscribeToChanges((stores) => events.push(stores));
    await deleteAnalysesForSource('s1');
    off();
    expect(await getAnalysis('s1', 'waveform')).toBeUndefined();
    expect(await getAnalysis('s1', 'pose')).toBeUndefined();
    expect((await getAnalysis('s2', 'waveform'))?.data).toBe(3);
    expect(events).toEqual([['analyses']]);
    // Nothing to delete: no error.
    await expect(deleteAnalysesForSource('unknown')).resolves.toBeUndefined();
  });
});

describe('meta', () => {
  it('round-trips arbitrary values and overwrites by key', async () => {
    expect(await getMeta('missing')).toBeUndefined();
    await setMeta('sync', { cursor: 12, ok: true });
    expect(await getMeta('sync')).toEqual({ cursor: 12, ok: true });
    await setMeta('sync', 'replaced');
    expect(await getMeta<string>('sync')).toBe('replaced');
  });
});

describe('change notifications', () => {
  it('reports which stores changed', async () => {
    const events: Array<readonly StoreName[]> = [];
    const off = subscribeToChanges((stores) => events.push(stores));
    await putRecord('projects', project('p1'));
    await putRecords('sections', [section('a', 'p1', 's1')]);
    await patchRecord('projects', 'p1', { title: 'x' });
    await softDelete('sections', ['a']);
    await hardDelete('projects', ['p1']);
    await setMeta('k', 1);
    off();
    expect(events).toEqual([['projects'], ['sections'], ['projects'], ['sections'], ['projects'], ['meta']]);
  });

  it('stays quiet for silent writes and for no-op batches', async () => {
    const listener = vi.fn();
    const off = subscribeToChanges(listener);
    await putRecord('projects', project('p1'), { silent: true });
    await putRecords('projects', [project('p2')], { silent: true });
    await putRecords('projects', []);
    await softDelete('projects', []);
    await hardDelete('projects', []);
    off();
    expect(listener).not.toHaveBeenCalled();
    expect((await listRecords('projects')).map((p) => p.id).sort()).toEqual(['p1', 'p2']);
  });

  it('stops calling a listener after unsubscribe, and tolerates unsubscribing during an emit', () => {
    const calls: string[] = [];
    let offA: () => void = () => undefined;
    offA = subscribeToChanges(() => {
      calls.push('a');
      offA();
    });
    const offB = subscribeToChanges(() => calls.push('b'));
    emitChange(['projects']);
    emitChange(['projects']);
    offB();
    emitChange(['projects']);
    expect(calls).toEqual(['a', 'b', 'b']);
  });
});

describe('isQuotaError', () => {
  it('recognises quota errors by name or message only', () => {
    expect(isQuotaError(new DOMException('full', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaError(new Error('The quota has been exceeded.'))).toBe(true);
    expect(isQuotaError(new Error('Disk QUOTA reached'))).toBe(true);
    expect(isQuotaError(new Error('Something else'))).toBe(false);
    expect(isQuotaError('quota')).toBe(false);
    expect(isQuotaError({ name: 'QuotaExceededError' })).toBe(false);
    expect(isQuotaError(undefined)).toBe(false);
  });
});
