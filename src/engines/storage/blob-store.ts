import type { BlobLocation } from '@/lib/types';
import { now } from '@/lib/util';
import { getDB, isQuotaError } from './db';

/**
 * Media bytes live outside the metadata stores.
 *
 *  - OPFS (Origin Private File System) is preferred: files are disk-backed, so a
 *    2 GB video is never held in memory, and reads return a lazy `File`.
 *  - IndexedDB blobs are the fallback (older Safari, private modes, Firefox ESR).
 *
 * Which one is used is decided by trying, not by sniffing the browser.
 */

export interface BlobStore {
  readonly location: Exclude<BlobLocation, 'handle' | 'none'>;
  put(key: string, blob: Blob, onProgress?: (written: number, total: number) => void, signal?: AbortSignal): Promise<void>;
  get(key: string): Promise<Blob | null>;
  delete(key: string): Promise<void>;
  list(): Promise<Array<{ key: string; sizeBytes: number }>>;
}

export class StorageFullError extends Error {
  constructor(message = 'Not enough storage space on this device.') {
    super(message);
    this.name = 'StorageFullError';
  }
}

const OPFS_DIR = 'media';

type WritableHandle = FileSystemFileHandle & {
  createWritable?: (options?: { keepExistingData?: boolean }) => Promise<FileSystemWritableFileStream>;
};

async function opfsDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage || typeof storage.getDirectory !== 'function') return null;
  try {
    const root = await storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create });
  } catch {
    return null;
  }
}

let opfsProbe: Promise<boolean> | null = null;

/** True when this browser can actually write a file to OPFS from the main thread. */
export function probeOpfs(): Promise<boolean> {
  opfsProbe ??= (async () => {
    const dir = await opfsDir(true);
    if (!dir) return false;
    const name = `.probe-${Math.random().toString(36).slice(2)}`;
    try {
      const handle = (await dir.getFileHandle(name, { create: true })) as WritableHandle;
      if (typeof handle.createWritable !== 'function') {
        await dir.removeEntry(name).catch(() => undefined);
        return false;
      }
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array([50, 56]));
      await writable.close();
      const file = await handle.getFile();
      await dir.removeEntry(name).catch(() => undefined);
      return file.size === 2;
    } catch {
      await dir.removeEntry(name).catch(() => undefined);
      return false;
    }
  })();
  return opfsProbe;
}

export const opfsStore: BlobStore = {
  location: 'opfs',
  async put(key, blob, onProgress, signal) {
    const dir = await opfsDir(true);
    if (!dir) throw new Error('OPFS is not available');
    const handle = (await dir.getFileHandle(key, { create: true })) as WritableHandle;
    if (typeof handle.createWritable !== 'function') throw new Error('OPFS writable streams are not available');
    const writable = await handle.createWritable();
    const total = blob.size;
    let written = 0;
    try {
      // Chunked so progress is real and memory stays flat for multi-GB files.
      const CHUNK = 8 * 1024 * 1024;
      while (written < total) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const slice = blob.slice(written, Math.min(total, written + CHUNK));
        await writable.write(slice);
        written += slice.size;
        onProgress?.(written, total);
      }
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      await dir.removeEntry(key).catch(() => undefined);
      if (isQuotaError(error)) throw new StorageFullError();
      throw error;
    }
  },
  async get(key) {
    const dir = await opfsDir(false);
    if (!dir) return null;
    try {
      const handle = await dir.getFileHandle(key);
      return await handle.getFile();
    } catch {
      return null;
    }
  },
  async delete(key) {
    const dir = await opfsDir(false);
    if (!dir) return;
    await dir.removeEntry(key).catch(() => undefined);
  },
  async list() {
    const dir = await opfsDir(false);
    if (!dir) return [];
    const out: Array<{ key: string; sizeBytes: number }> = [];
    const entries = (dir as unknown as { entries?: () => AsyncIterable<[string, FileSystemHandle]> }).entries?.();
    if (!entries) return out;
    for await (const [name, handle] of entries) {
      if (handle.kind !== 'file' || name.startsWith('.probe-')) continue;
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        out.push({ key: name, sizeBytes: file.size });
      } catch {
        /* unreadable entry: ignore */
      }
    }
    return out;
  },
};

export const idbStore: BlobStore = {
  location: 'idb',
  async put(key, blob, onProgress, signal) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const db = await getDB();
    try {
      await db.put('blobs', { key, blob, sizeBytes: blob.size, createdAt: now() });
    } catch (error) {
      if (isQuotaError(error)) throw new StorageFullError();
      throw error;
    }
    onProgress?.(blob.size, blob.size);
  },
  async get(key) {
    const db = await getDB();
    const record = await db.get('blobs', key);
    return record?.blob ?? null;
  },
  async delete(key) {
    const db = await getDB();
    await db.delete('blobs', key);
  },
  async list() {
    const db = await getDB();
    const out: Array<{ key: string; sizeBytes: number }> = [];
    let cursor = await db.transaction('blobs').store.openCursor();
    while (cursor) {
      out.push({ key: cursor.value.key, sizeBytes: cursor.value.sizeBytes });
      cursor = await cursor.continue();
    }
    return out;
  },
};

export function storeFor(location: BlobLocation | undefined): BlobStore | null {
  if (location === 'opfs') return opfsStore;
  if (location === 'idb') return idbStore;
  return null;
}

export interface SaveResult {
  location: 'opfs' | 'idb';
  key: string;
}

/**
 * Persists a blob, preferring OPFS. Throws `StorageFullError` when neither backend has room.
 */
export async function saveBlob(
  key: string,
  blob: Blob,
  onProgress?: (written: number, total: number) => void,
  signal?: AbortSignal,
): Promise<SaveResult> {
  if (await probeOpfs()) {
    try {
      await opfsStore.put(key, blob, onProgress, signal);
      return { location: 'opfs', key };
    } catch (error) {
      if (error instanceof StorageFullError) throw error;
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      // Fall through to IndexedDB for any other OPFS failure.
    }
  }
  await idbStore.put(key, blob, onProgress, signal);
  return { location: 'idb', key };
}

export async function loadBlob(location: BlobLocation | undefined, key: string | undefined): Promise<Blob | null> {
  if (!key) return null;
  const store = storeFor(location);
  if (!store) return null;
  try {
    return await store.get(key);
  } catch {
    return null;
  }
}

export async function removeBlob(location: BlobLocation | undefined, key: string | undefined): Promise<void> {
  if (!key) return;
  const store = storeFor(location);
  if (!store) return;
  await store.delete(key).catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Quota                                                               */
/* ------------------------------------------------------------------ */

export interface StorageEstimate {
  /** Bytes used by this origin, when the browser reports it. */
  usageBytes: number | null;
  /** Bytes this origin may use. Browsers report an estimate, and may evict earlier. */
  quotaBytes: number | null;
  /** True once the browser has promised not to evict without asking. null = cannot tell. */
  persisted: boolean | null;
}

export async function estimateStorage(): Promise<StorageEstimate> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage) return { usageBytes: null, quotaBytes: null, persisted: null };
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  let persisted: boolean | null = null;
  try {
    if (typeof storage.estimate === 'function') {
      const estimate = await storage.estimate();
      usageBytes = estimate.usage ?? null;
      quotaBytes = estimate.quota ?? null;
    }
  } catch {
    /* not available */
  }
  try {
    if (typeof storage.persisted === 'function') persisted = await storage.persisted();
  } catch {
    /* not available */
  }
  return { usageBytes, quotaBytes, persisted };
}

/** Asks the browser to keep our data. Returns the resulting state (null = API missing). */
export async function requestPersistence(): Promise<boolean | null> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage || typeof storage.persist !== 'function') return null;
  try {
    return await storage.persist();
  } catch {
    return null;
  }
}

export type StoragePressure = 'ok' | 'low' | 'critical' | 'unknown';

/** Classifies remaining room. `neededBytes` lets callers ask "can this file fit?". */
export function storagePressure(estimate: StorageEstimate, neededBytes = 0): StoragePressure {
  if (estimate.usageBytes === null || estimate.quotaBytes === null || estimate.quotaBytes <= 0) return 'unknown';
  const free = estimate.quotaBytes - estimate.usageBytes - neededBytes;
  if (free <= 0) return 'critical';
  const ratio = (estimate.usageBytes + neededBytes) / estimate.quotaBytes;
  if (ratio >= 0.95 || free < 50 * 1024 * 1024) return 'critical';
  if (ratio >= 0.8 || free < 300 * 1024 * 1024) return 'low';
  return 'ok';
}
