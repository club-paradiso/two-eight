import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StorageFullError,
  estimateStorage,
  idbStore,
  loadBlob,
  opfsStore,
  probeOpfs,
  removeBlob,
  requestPersistence,
  saveBlob,
  storeFor,
  storagePressure,
  type StorageEstimate,
} from './blob-store';
import { DB_NAME, closeDatabaseForTests } from './db';
import type * as DbModule from './db';

const MB = 1024 * 1024;
const GB = 1024 * MB;

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await deleteDB(DB_NAME);
}

const cleanups: Array<() => Promise<void>> = [];

beforeEach(resetDatabase);

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  vi.doUnmock('./db');
  vi.resetModules();
  await resetDatabase();
});

describe('in a runtime without OPFS (node + fake-indexeddb)', () => {
  it('probeOpfs reports false', async () => {
    expect(await probeOpfs()).toBe(false);
  });

  it('saveBlob falls back to IndexedDB and round-trips bytes and type', async () => {
    const progress: Array<[number, number]> = [];
    const result = await saveBlob('clip-1', new Blob(['hello two-eight'], { type: 'video/webm' }), (w, t) => progress.push([w, t]));
    expect(result).toEqual({ location: 'idb', key: 'clip-1' });
    expect(progress).toEqual([[15, 15]]);

    const loaded = await loadBlob('idb', 'clip-1');
    expect(loaded).not.toBeNull();
    expect(loaded?.type).toBe('video/webm');
    expect(await loaded?.text()).toBe('hello two-eight');
    expect(await idbStore.list()).toEqual([{ key: 'clip-1', sizeBytes: 15 }]);
  });

  it('saveBlob honours an already-aborted signal and stores nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(saveBlob('aborted', new Blob(['x']), undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await loadBlob('idb', 'aborted')).toBeNull();
  });

  it('loadBlob returns null for missing keys, missing locations and metadata-only locations', async () => {
    await saveBlob('present', new Blob(['x']));
    expect(await loadBlob('idb', 'absent')).toBeNull();
    expect(await loadBlob('idb', undefined)).toBeNull();
    expect(await loadBlob('idb', '')).toBeNull();
    expect(await loadBlob(undefined, 'present')).toBeNull();
    expect(await loadBlob('none', 'present')).toBeNull();
    expect(await loadBlob('handle', 'present')).toBeNull();
    // OPFS is not there at all: still null, never a throw.
    expect(await loadBlob('opfs', 'present')).toBeNull();
  });

  it('removeBlob deletes the bytes and tolerates missing keys and locations', async () => {
    await saveBlob('a', new Blob(['1']));
    await saveBlob('b', new Blob(['22']));
    await removeBlob('idb', 'a');
    expect(await loadBlob('idb', 'a')).toBeNull();
    expect(await loadBlob('idb', 'b')).not.toBeNull();
    await expect(removeBlob('idb', 'a')).resolves.toBeUndefined();
    await expect(removeBlob('idb', undefined)).resolves.toBeUndefined();
    await expect(removeBlob('none', 'b')).resolves.toBeUndefined();
    await expect(removeBlob('opfs', 'b')).resolves.toBeUndefined();
    expect(await idbStore.list()).toEqual([{ key: 'b', sizeBytes: 2 }]);
  });

  it('opfsStore degrades to empty answers instead of throwing, except for writes', async () => {
    expect(await opfsStore.get('x')).toBeNull();
    expect(await opfsStore.list()).toEqual([]);
    await expect(opfsStore.delete('x')).resolves.toBeUndefined();
    await expect(opfsStore.put('x', new Blob(['1']))).rejects.toThrow('OPFS is not available');
  });

  it('storeFor maps locations to backends', () => {
    expect(storeFor('opfs')).toBe(opfsStore);
    expect(storeFor('idb')).toBe(idbStore);
    expect(storeFor('handle')).toBeNull();
    expect(storeFor('none')).toBeNull();
    expect(storeFor(undefined)).toBeNull();
  });

  it('turns an IndexedDB quota failure into StorageFullError', async () => {
    vi.resetModules();
    vi.doMock('./db', async (importOriginal) => {
      const actual = await importOriginal<typeof DbModule>();
      return {
        ...actual,
        getDB: async () => ({
          put: async () => {
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          },
        }),
      };
    });
    const fresh = await import('./blob-store');
    await expect(fresh.saveBlob('big', new Blob(['x']))).rejects.toBeInstanceOf(fresh.StorageFullError);
  });

  it('passes other IndexedDB failures through unchanged', async () => {
    vi.resetModules();
    vi.doMock('./db', async (importOriginal) => {
      const actual = await importOriginal<typeof DbModule>();
      return {
        ...actual,
        getDB: async () => ({
          put: async () => {
            throw new Error('DataCloneError');
          },
        }),
      };
    });
    const fresh = await import('./blob-store');
    await expect(fresh.idbStore.put('k', new Blob(['x']))).rejects.toThrow('DataCloneError');
  });
});

/* ------------------------------------------------------------------ */
/* OPFS, with an in-memory stand-in for navigator.storage.getDirectory */
/* ------------------------------------------------------------------ */

interface FakeOpfsOptions {
  /** Thrown by every write except the probe's. */
  writeError?: Error;
  /** Safari before 17: file handles exist but cannot be written from the main thread. */
  noCreateWritable?: boolean;
}

function installFakeOpfs(options: FakeOpfsOptions = {}) {
  const files = new Map<string, Blob>();
  const notFound = () => new DOMException('not found', 'NotFoundError');
  const fileHandle = (name: string) => ({
    kind: 'file' as const,
    name,
    async getFile() {
      const blob = files.get(name);
      if (!blob) throw notFound();
      return new File([blob], name, { type: blob.type });
    },
    ...(options.noCreateWritable
      ? {}
      : {
          async createWritable() {
            const parts: Blob[] = [];
            return {
              async write(chunk: BlobPart) {
                if (options.writeError && !name.startsWith('.probe-')) throw options.writeError;
                parts.push(new Blob([chunk]));
              },
              async close() {
                files.set(name, new Blob(parts));
              },
              async abort() {},
            };
          },
        }),
  });
  const dir = {
    async getFileHandle(name: string, opts: { create?: boolean } = {}) {
      if (!files.has(name)) {
        if (!opts.create) throw notFound();
        files.set(name, new Blob([]));
      }
      return fileHandle(name);
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) throw notFound();
    },
    async *entries() {
      for (const name of Array.from(files.keys())) yield [name, fileHandle(name)] as const;
      yield ['nested-dir', { kind: 'directory' as const, name: 'nested-dir' }] as const;
    },
  };
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
  });
  return files;
}

/** A fresh copy of the module, so the cached OPFS probe starts over. */
async function freshBlobStore() {
  vi.resetModules();
  const db = await import('./db');
  cleanups.push(() => db.closeDatabaseForTests());
  return import('./blob-store');
}

describe('with OPFS available', () => {
  it('prefers OPFS, writes in chunks with real progress and reads the file back', async () => {
    const files = installFakeOpfs();
    const store = await freshBlobStore();
    expect(await store.probeOpfs()).toBe(true);
    // The probe cleans up after itself.
    expect(Array.from(files.keys())).toEqual([]);

    const size = 17 * MB + 5;
    const progress: Array<[number, number]> = [];
    const result = await store.saveBlob('large', new Blob([new Uint8Array(size)], { type: 'video/mp4' }), (w, t) =>
      progress.push([w, t]),
    );
    expect(result).toEqual({ location: 'opfs', key: 'large' });
    expect(progress).toEqual([
      [8 * MB, size],
      [16 * MB, size],
      [size, size],
    ]);
    expect((await store.loadBlob('opfs', 'large'))?.size).toBe(size);
    expect(await store.loadBlob('idb', 'large')).toBeNull();
    expect(await store.opfsStore.list()).toEqual([{ key: 'large', sizeBytes: size }]);

    await store.removeBlob('opfs', 'large');
    expect(await store.loadBlob('opfs', 'large')).toBeNull();
  });

  it('reports StorageFullError on an OPFS quota failure without falling back, and removes the partial file', async () => {
    const files = installFakeOpfs({ writeError: new DOMException('full', 'QuotaExceededError') });
    const store = await freshBlobStore();
    await expect(store.saveBlob('k', new Blob(['data']))).rejects.toBeInstanceOf(store.StorageFullError);
    expect(files.has('k')).toBe(false);
    expect(await store.loadBlob('idb', 'k')).toBeNull();
  });

  it('falls back to IndexedDB when OPFS fails for another reason', async () => {
    const files = installFakeOpfs({ writeError: new Error('disk hiccup') });
    const store = await freshBlobStore();
    expect(await store.saveBlob('k', new Blob(['data']))).toEqual({ location: 'idb', key: 'k' });
    expect(files.has('k')).toBe(false);
    expect(await (await store.loadBlob('idb', 'k'))?.text()).toBe('data');
  });

  it('rethrows an abort instead of retrying in IndexedDB', async () => {
    installFakeOpfs();
    const store = await freshBlobStore();
    const controller = new AbortController();
    controller.abort();
    await expect(store.saveBlob('k', new Blob(['data']), undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await store.loadBlob('idb', 'k')).toBeNull();
  });

  it('treats OPFS without writable streams as unavailable', async () => {
    installFakeOpfs({ noCreateWritable: true });
    const store = await freshBlobStore();
    expect(await store.probeOpfs()).toBe(false);
    expect((await store.saveBlob('k', new Blob(['data']))).location).toBe('idb');
  });
});

describe('estimateStorage / requestPersistence', () => {
  it('reports unknowns when navigator.storage is absent', async () => {
    expect(await estimateStorage()).toEqual({ usageBytes: null, quotaBytes: null, persisted: null });
    expect(await requestPersistence()).toBeNull();
    vi.stubGlobal('navigator', undefined);
    expect(await estimateStorage()).toEqual({ usageBytes: null, quotaBytes: null, persisted: null });
    expect(await requestPersistence()).toBeNull();
    vi.stubGlobal('navigator', { storage: {} });
    expect(await estimateStorage()).toEqual({ usageBytes: null, quotaBytes: null, persisted: null });
    expect(await requestPersistence()).toBeNull();
  });

  it('passes through what the browser reports', async () => {
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => ({ usage: 5 * MB, quota: 2 * GB }),
        persisted: async () => true,
        persist: async () => false,
      },
    });
    expect(await estimateStorage()).toEqual({ usageBytes: 5 * MB, quotaBytes: 2 * GB, persisted: true });
    expect(await requestPersistence()).toBe(false);
  });

  it('keeps going when one of the APIs fails or answers partially', async () => {
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => {
          throw new Error('nope');
        },
        persisted: async () => false,
        persist: async () => {
          throw new Error('denied');
        },
      },
    });
    expect(await estimateStorage()).toEqual({ usageBytes: null, quotaBytes: null, persisted: false });
    expect(await requestPersistence()).toBeNull();

    vi.stubGlobal('navigator', { storage: { estimate: async () => ({}) } });
    expect(await estimateStorage()).toEqual({ usageBytes: null, quotaBytes: null, persisted: null });
  });
});

describe('storagePressure', () => {
  const est = (usageBytes: number | null, quotaBytes: number | null): StorageEstimate => ({ usageBytes, quotaBytes, persisted: null });

  it('is unknown without usage or a positive quota', () => {
    expect(storagePressure(est(null, 10 * GB))).toBe('unknown');
    expect(storagePressure(est(1 * GB, null))).toBe('unknown');
    expect(storagePressure(est(0, 0))).toBe('unknown');
    expect(storagePressure(est(0, -1))).toBe('unknown');
  });

  it('is critical when nothing is left or the file does not fit', () => {
    expect(storagePressure(est(10 * GB, 10 * GB))).toBe('critical');
    expect(storagePressure(est(1 * GB, 10 * GB), 9 * GB)).toBe('critical');
    expect(storagePressure(est(1 * GB, 10 * GB), 9 * GB + 1)).toBe('critical');
  });

  it('is critical at ≥ 95 % used or under 50 MB free', () => {
    expect(storagePressure(est(95 * GB, 100 * GB))).toBe('critical'); // 5 GB free, but 95 %
    expect(storagePressure(est(51 * MB, 100 * MB))).toBe('critical'); // 51 %, but 49 MB free
  });

  it('is low at ≥ 80 % used or under 300 MB free', () => {
    expect(storagePressure(est(80 * GB, 100 * GB))).toBe('low');
    expect(storagePressure(est(94 * GB, 100 * GB))).toBe('low');
    expect(storagePressure(est(800 * MB, 1 * GB))).toBe('low'); // 78 %, 224 MB free
    expect(storagePressure(est(0, 299 * MB))).toBe('low');
  });

  it('is ok with room to spare, and counts the bytes about to be written', () => {
    expect(storagePressure(est(1 * GB, 10 * GB))).toBe('ok');
    expect(storagePressure(est(0, 400 * MB))).toBe('ok');
    expect(storagePressure(est(1 * GB, 10 * GB), 6 * GB)).toBe('ok'); // 70 %
    expect(storagePressure(est(1 * GB, 10 * GB), 7 * GB)).toBe('low'); // 80 %
    expect(storagePressure(est(1 * GB, 10 * GB), Math.round(8.6 * GB))).toBe('critical'); // 96 %
  });
});

describe('StorageFullError', () => {
  it('is a named Error with a plain-language default message', () => {
    const error = new StorageFullError();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('StorageFullError');
    expect(error.message).toMatch(/storage/i);
  });
});
