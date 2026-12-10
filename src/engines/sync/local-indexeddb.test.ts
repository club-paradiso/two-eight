import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idbStore } from '@/engines/storage/blob-store';
import { DB_NAME, closeDatabaseForTests, getAnalysis, listAllRecords, putAnalysis, putRecord, softDelete } from '@/engines/storage/db';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/types';
import { SyncEngine } from './engine';
import { createIndexedDbLocalAdapter } from './local-indexeddb';
import { FakeCloud, MemoryDevice } from './testing/fakes';
import { ALICE, bookmark, project, source } from './testing/fixtures';
import type { LocalAdapter } from './types';

/**
 * The real device adapter on top of the app's IndexedDB layer (fake-indexeddb in Node),
 * synced through the engine against the in-memory cloud and a second, in-memory device.
 */

let settings: Settings;
let adapter: LocalAdapter;

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await resetDatabase();
  settings = { ...DEFAULT_SETTINGS };
  adapter = createIndexedDbLocalAdapter({
    getSettings: () => settings,
    applySettings: (next) => {
      settings = next;
    },
  });
});

afterEach(async () => {
  await resetDatabase();
});

function engine(local: LocalAdapter, cloud: FakeCloud, debounceMs = 0) {
  return new SyncEngine(local, cloud.connect(ALICE.id), {
    user: ALICE,
    isEnabled: () => true,
    isOnline: () => true,
    events: null,
    adoptLocalData: true,
    debounceMs,
    pollIntervalMs: 0,
  });
}

describe('IndexedDB local adapter', () => {
  it('syncs both ways and stores pulled records with their own timestamps', async () => {
    const cloud = new FakeCloud();
    await putRecord('projects', project('p1', 100), { preserveTimestamps: true });
    await putRecord('sources', source('s1', 'p1', 100, { storage: 'opfs' }), { preserveTimestamps: true });
    await putRecord('bookmarks', bookmark('b1', 'p1', 's1', 100), { preserveTimestamps: true });
    await softDelete('bookmarks', ['b1']);
    settings = { ...settings, theme: 'light', updatedAt: 50 };

    const a = engine(adapter, cloud);
    expect(await a.syncNow()).toMatchObject({ pushed: 4, error: null });
    const tomb = cloud.row(ALICE.id, 'bookmarks', 'b1');
    expect(tomb?.deletedAt).toEqual(expect.any(Number));
    expect(tomb?.data).toMatchObject({ projectId: 'p1', sourceId: 's1' });

    const other = new MemoryDevice();
    const b = engine(other, cloud);
    await b.syncNow();
    other.put('projects', { ...other.record('projects', 'p1')!, title: 'renamed elsewhere', updatedAt: 5_000 });
    other.put('sources', { ...other.record('sources', 's1')!, title: 'renamed too', updatedAt: 5_000 });
    other.softDelete('projects', 'p1', 6_000);
    other.editSettings({ theme: 'dark', updatedAt: 7_000 });
    await b.syncNow();

    expect(await a.syncNow()).toMatchObject({ pulled: 3, error: null });
    const projects = await listAllRecords('projects');
    expect(projects).toEqual([{ id: 'p1', createdAt: 1, updatedAt: 6_000, deletedAt: 6_000 }]);
    const [s1] = await listAllRecords('sources');
    // The record keeps the pulled timestamp (not "now") and this device's storage location.
    expect(s1).toMatchObject({ title: 'renamed too', updatedAt: 5_000, storage: 'opfs' });
    expect(settings).toMatchObject({ theme: 'dark', updatedAt: 7_000 });
    expect(await a.syncNow()).toMatchObject({ pulled: 0, pushed: 0 });
  });

  it('finds media bytes stored in IndexedDB on this device', async () => {
    const cloud = new FakeCloud();
    const other = new MemoryDevice();
    other.put('sources', source('s1', 'p1', 100));
    other.put('sources', source('s2', 'p1', 100));
    await engine(other, cloud).syncNow();
    await idbStore.put('blob-s1', new Blob([new Uint8Array(4)], { type: 'video/mp4' }));
    expect(await adapter.hasLocalBlob('blob-s1')).toBe('idb');
    expect(await adapter.hasLocalBlob('../blob-s1')).toBeNull();

    await engine(adapter, cloud).syncNow();
    const sources = await listAllRecords('sources');
    expect(sources.find((s) => s.id === 's1')?.storage).toBe('idb');
    expect(sources.find((s) => s.id === 's2')?.storage).toBe('none');
  });

  it('a source deleted on another device frees its local bytes, unless another source still uses them', async () => {
    const cloud = new FakeCloud();
    await putRecord('sources', source('s1', 'p1', 100, { storage: 'idb', blobKey: 'blob-1' }), { preserveTimestamps: true });
    await putRecord('sources', source('s2', 'p1', 100, { storage: 'idb', blobKey: 'blob-2' }), { preserveTimestamps: true });
    await putRecord('sources', source('s2copy', 'p2', 100, { storage: 'idb', blobKey: 'blob-2' }), { preserveTimestamps: true });
    for (const key of ['blob-1', 'blob-2']) await idbStore.put(key, new Blob([new Uint8Array(8)], { type: 'video/mp4' }));
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'waveform', version: 1, data: [1, 2, 3] });
    const a = engine(adapter, cloud);
    await a.syncNow();

    const other = new MemoryDevice();
    const b = engine(other, cloud);
    await b.syncNow();
    other.softDelete('sources', 's1', 500);
    other.softDelete('sources', 's2', 500);
    await b.syncNow();
    expect(await a.syncNow()).toMatchObject({ pulled: 2, error: null });

    expect(await idbStore.get('blob-1')).toBeNull();
    expect(await idbStore.get('blob-2')).not.toBeNull(); // still used by s2copy
    expect(await getAnalysis('s1', 'waveform')).toBeUndefined();
  });

  it('mergeMany writes all or nothing', async () => {
    await putRecord('projects', project('keep', 1), { preserveTimestamps: true });
    const failing = adapter.mergeMany('projects', ['new1', 'keep'], (id) => {
      if (id === 'keep') throw new Error('merge failed');
      return project(id, 2);
    });
    await expect(failing).rejects.toThrow('merge failed');
    expect((await listAllRecords('projects')).map((p) => p.id)).toEqual(['keep']);
    expect(await adapter.mergeMany('projects', ['new1', 'keep'], (id, local) => (local ? null : project(id, 2)))).toBe(1);
  });

  it('keeps sync bookkeeping in meta', async () => {
    await adapter.setMeta('sync:test', { a: 1 });
    expect(await adapter.getMeta('sync:test')).toEqual({ a: 1 });
    await adapter.deleteMeta(['sync:test']);
    expect(await adapter.getMeta('sync:test')).toBeUndefined();
  });

  it("a local edit through the storage layer schedules a sync; the engine's own writes do not", async () => {
    const cloud = new FakeCloud();
    const a = engine(adapter, cloud);
    a.start();
    try {
      await vi.waitFor(() => expect(a.getState().lastReport).not.toBeNull());
      await putRecord('projects', project('p1', 100), { preserveTimestamps: true });
      await vi.waitFor(() => expect(cloud.row(ALICE.id, 'projects', 'p1')).toBeDefined());

      const other = new MemoryDevice();
      const b = engine(other, cloud);
      await b.syncNow();
      other.put('projects', project('p2', 200));
      await b.syncNow();
      await a.syncNow(); // writes p2 locally
      await vi.waitFor(() => expect(a.getState().status).toBe('idle'));
      const calls = cloud.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(cloud.calls.length).toBe(calls);
      expect((await listAllRecords('projects')).map((p) => p.id).sort()).toEqual(['p1', 'p2']);
    } finally {
      a.stop();
    }
  });
});
