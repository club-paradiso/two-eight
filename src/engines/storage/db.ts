import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction, type StoreNames } from 'idb';
import type {
  AnalysisRecord,
  BeatGrid,
  Bookmark,
  Collection,
  KeyFrame,
  PracticeSession,
  Project,
  Section,
  SourceRecord,
  SyncedStoreName,
  SyncedStores,
} from '@/lib/types';
import { now } from '@/lib/util';

export const DB_NAME = 'two-eight';
/** Bump together with a new entry in `MIGRATIONS`. Never edit a shipped migration. */
export const DB_VERSION = 2;

export interface StoredBlob {
  key: string;
  blob: Blob;
  sizeBytes: number;
  createdAt: number;
}

export interface MetaRecord {
  key: string;
  value: unknown;
}

export interface TwoEightSchema extends DBSchema {
  projects: { key: string; value: Project; indexes: { updatedAt: number; status: string } };
  sources: { key: string; value: SourceRecord; indexes: { projectId: string } };
  sections: { key: string; value: Section; indexes: { projectId: string; sourceId: string } };
  beatGrids: { key: string; value: BeatGrid; indexes: { projectId: string } };
  bookmarks: { key: string; value: Bookmark; indexes: { projectId: string; sourceId: string } };
  keyframes: { key: string; value: KeyFrame; indexes: { projectId: string; sourceId: string } };
  sessions: { key: string; value: PracticeSession; indexes: { projectId: string; startedAt: number } };
  collections: { key: string; value: Collection };
  analyses: { key: string; value: AnalysisRecord; indexes: { sourceId: string; projectId: string } };
  blobs: { key: string; value: StoredBlob };
  meta: { key: string; value: MetaRecord };
}

export type TwoEightDB = IDBPDatabase<TwoEightSchema>;
type UpgradeTx = IDBPTransaction<TwoEightSchema, StoreNames<TwoEightSchema>[], 'versionchange'>;

/**
 * Ordered schema migrations. Index i upgrades version i → i+1.
 * They run inside the single versionchange transaction, so a failed upgrade leaves the old data intact.
 */
export const MIGRATIONS: Array<(db: TwoEightDB, tx: UpgradeTx) => void> = [
  // v1 — initial schema.
  (db) => {
    const projects = db.createObjectStore('projects', { keyPath: 'id' });
    projects.createIndex('updatedAt', 'updatedAt');
    projects.createIndex('status', 'status');

    db.createObjectStore('sources', { keyPath: 'id' }).createIndex('projectId', 'projectId');

    const sections = db.createObjectStore('sections', { keyPath: 'id' });
    sections.createIndex('projectId', 'projectId');
    sections.createIndex('sourceId', 'sourceId');

    db.createObjectStore('beatGrids', { keyPath: 'id' }).createIndex('projectId', 'projectId');

    const bookmarks = db.createObjectStore('bookmarks', { keyPath: 'id' });
    bookmarks.createIndex('projectId', 'projectId');
    bookmarks.createIndex('sourceId', 'sourceId');

    const sessions = db.createObjectStore('sessions', { keyPath: 'id' });
    sessions.createIndex('projectId', 'projectId');
    sessions.createIndex('startedAt', 'startedAt');

    db.createObjectStore('collections', { keyPath: 'id' });

    db.createObjectStore('analyses', { keyPath: 'id' }).createIndex('sourceId', 'sourceId');
    db.createObjectStore('blobs', { keyPath: 'key' });
    db.createObjectStore('meta', { keyPath: 'key' });
  },
  // v2 — user-pinned key frames; analyses become queryable per project (needed for selective deletion).
  (db, tx) => {
    const keyframes = db.createObjectStore('keyframes', { keyPath: 'id' });
    keyframes.createIndex('projectId', 'projectId');
    keyframes.createIndex('sourceId', 'sourceId');
    tx.objectStore('analyses').createIndex('projectId', 'projectId');
  },
];

let dbPromise: Promise<TwoEightDB> | null = null;

export function openDatabase(name: string = DB_NAME, version: number = DB_VERSION): Promise<TwoEightDB> {
  return openDB<TwoEightSchema>(name, version, {
    upgrade(db, oldVersion, newVersion, tx) {
      const target = newVersion ?? version;
      for (let v = oldVersion; v < target; v += 1) {
        const migrate = MIGRATIONS[v];
        if (!migrate) throw new Error(`Missing migration for schema version ${v + 1}`);
        migrate(db, tx);
      }
    },
    blocked() {
      emitChange(['meta']);
    },
    blocking(_current, _blocked, event) {
      // Another tab wants to upgrade: let it, this tab will reopen lazily.
      (event.target as IDBDatabase | null)?.close();
      dbPromise = null;
    },
    terminated() {
      dbPromise = null;
    },
  });
}

export function getDB(): Promise<TwoEightDB> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new StorageUnavailableError('IndexedDB is not available in this browser context.'));
  }
  if (!dbPromise) {
    dbPromise = openDatabase().catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

/** Test hook: closes and forgets the cached connection. */
export async function closeDatabaseForTests(): Promise<void> {
  if (dbPromise) {
    try {
      (await dbPromise).close();
    } catch {
      /* already closed */
    }
  }
  dbPromise = null;
}

export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}

export function isQuotaError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'QuotaExceededError' || /quota/i.test(error.message);
}

/* ------------------------------------------------------------------ */
/* Change notifications                                                */
/* ------------------------------------------------------------------ */

export type StoreName = StoreNames<TwoEightSchema>;
type Listener = (stores: readonly StoreName[]) => void;

const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  try {
    channel = new BroadcastChannel('two-eight-db');
    channel.onmessage = (event: MessageEvent<{ stores?: StoreName[] }>) => {
      const stores = event.data?.stores;
      if (Array.isArray(stores)) for (const listener of Array.from(listeners)) listener(stores);
    };
  } catch {
    channel = null;
  }
  return channel;
}

export function subscribeToChanges(listener: Listener): () => void {
  getChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitChange(stores: readonly StoreName[]): void {
  for (const listener of Array.from(listeners)) listener(stores);
  try {
    getChannel()?.postMessage({ stores });
  } catch {
    /* channel closed */
  }
}

/* ------------------------------------------------------------------ */
/* Generic record access for synced stores                             */
/* ------------------------------------------------------------------ */

export async function getRecord<S extends SyncedStoreName>(store: S, id: string): Promise<SyncedStores[S] | undefined> {
  const db = await getDB();
  const value = (await db.get(store, id)) as SyncedStores[S] | undefined;
  return value && !value.deletedAt ? value : undefined;
}

/** Live (non-deleted) records. */
export async function listRecords<S extends SyncedStoreName>(store: S): Promise<SyncedStores[S][]> {
  const db = await getDB();
  const all = (await db.getAll(store)) as SyncedStores[S][];
  return all.filter((record) => !record.deletedAt);
}

/** Includes tombstones — for sync and backup only. */
export async function listAllRecords<S extends SyncedStoreName>(store: S): Promise<SyncedStores[S][]> {
  const db = await getDB();
  return (await db.getAll(store)) as SyncedStores[S][];
}

/** Stores that also carry a `sourceId` index; every indexed store has `projectId`. */
type SourceIndexedStore = 'sections' | 'bookmarks' | 'keyframes';
export type IndexOf<S extends string> = S extends SourceIndexedStore ? 'projectId' | 'sourceId' : 'projectId';

export async function listByIndex<S extends 'sources' | 'sections' | 'bookmarks' | 'keyframes' | 'sessions' | 'beatGrids'>(
  store: S,
  index: IndexOf<S>,
  value: string,
): Promise<SyncedStores[S][]> {
  const db = await getDB();
  // `IndexOf` restricts the index to the ones the schema creates for this store.
  const all = (await (db as unknown as IDBPDatabase).getAllFromIndex(store, index, value)) as SyncedStores[S][];
  return all.filter((record) => !record.deletedAt);
}

export interface PutOptions {
  /** Keep the record's own `updatedAt` (sync pulls, restores). */
  preserveTimestamps?: boolean;
  silent?: boolean;
}

export async function putRecord<S extends SyncedStoreName>(
  store: S,
  record: SyncedStores[S],
  options: PutOptions = {},
): Promise<SyncedStores[S]> {
  const db = await getDB();
  const next = options.preserveTimestamps ? record : { ...record, updatedAt: now() };
  await (db as unknown as IDBPDatabase).put(store, next);
  if (!options.silent) emitChange([store]);
  return next;
}

export async function putRecords<S extends SyncedStoreName>(
  store: S,
  records: readonly SyncedStores[S][],
  options: PutOptions = {},
): Promise<void> {
  if (records.length === 0) return;
  const db = await getDB();
  const tx = (db as unknown as IDBPDatabase).transaction(store, 'readwrite');
  const stamp = now();
  for (const record of records) {
    void tx.store.put(options.preserveTimestamps ? record : { ...record, updatedAt: stamp });
  }
  await tx.done;
  if (!options.silent) emitChange([store]);
}

/** Applies a partial change to an existing record. Returns undefined when it no longer exists. */
export async function patchRecord<S extends SyncedStoreName>(
  store: S,
  id: string,
  patch: Partial<SyncedStores[S]>,
): Promise<SyncedStores[S] | undefined> {
  const db = await getDB();
  const tx = (db as unknown as IDBPDatabase).transaction(store, 'readwrite');
  const current = (await tx.store.get(id)) as SyncedStores[S] | undefined;
  if (!current || current.deletedAt) {
    await tx.done;
    return undefined;
  }
  const next = { ...current, ...patch, id: current.id, updatedAt: now() } as SyncedStores[S];
  await tx.store.put(next);
  await tx.done;
  emitChange([store]);
  return next;
}

/**
 * Soft delete: the record becomes a tombstone so other devices learn about the
 * deletion. Tombstones are purged by `purgeTombstones` once they are old enough.
 */
export async function softDelete<S extends SyncedStoreName>(store: S, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDB();
  const tx = (db as unknown as IDBPDatabase).transaction(store, 'readwrite');
  const stamp = now();
  for (const id of ids) {
    const current = (await tx.store.get(id)) as SyncedStores[S] | undefined;
    if (!current) continue;
    const tombstone = { id: current.id, createdAt: current.createdAt, updatedAt: stamp, deletedAt: stamp };
    // Tombstones keep parent ids so index queries still find them for sync.
    const parents: Record<string, unknown> = {};
    for (const key of ['projectId', 'sourceId'] as const) {
      const value = (current as unknown as Record<string, unknown>)[key];
      if (value !== undefined) parents[key] = value;
    }
    await tx.store.put({ ...parents, ...tombstone });
  }
  await tx.done;
  emitChange([store]);
}

export async function hardDelete(store: StoreName, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDB();
  const tx = (db as unknown as IDBPDatabase).transaction(store, 'readwrite');
  for (const id of ids) void tx.store.delete(id);
  await tx.done;
  emitChange([store]);
}

/** Removes tombstones older than `olderThanMs`. Safe once every device has synced past them. */
export async function purgeTombstones(olderThanMs: number): Promise<number> {
  const db = await getDB();
  const cutoff = now() - olderThanMs;
  let removed = 0;
  const stores: SyncedStoreName[] = [
    'projects',
    'sources',
    'sections',
    'beatGrids',
    'bookmarks',
    'keyframes',
    'sessions',
    'collections',
  ];
  for (const store of stores) {
    const tx = (db as unknown as IDBPDatabase).transaction(store, 'readwrite');
    let cursor = await tx.store.openCursor();
    while (cursor) {
      const value = cursor.value as { deletedAt?: number };
      if (value.deletedAt && value.deletedAt < cutoff) {
        await cursor.delete();
        removed += 1;
      }
      cursor = await cursor.continue();
    }
    await tx.done;
  }
  return removed;
}

/* ------------------------------------------------------------------ */
/* Analyses + meta                                                     */
/* ------------------------------------------------------------------ */

export function analysisId(sourceId: string, kind: AnalysisRecord['kind']): string {
  return `${sourceId}:${kind}`;
}

export async function getAnalysis<T>(
  sourceId: string,
  kind: AnalysisRecord['kind'],
  version?: number,
): Promise<AnalysisRecord<T> | undefined> {
  const db = await getDB();
  const record = (await db.get('analyses', analysisId(sourceId, kind))) as AnalysisRecord<T> | undefined;
  if (!record) return undefined;
  if (version !== undefined && record.version !== version) return undefined;
  return record;
}

export async function putAnalysis<T>(record: Omit<AnalysisRecord<T>, 'id' | 'createdAt'>): Promise<AnalysisRecord<T>> {
  const db = await getDB();
  const full: AnalysisRecord<T> = { ...record, id: analysisId(record.sourceId, record.kind), createdAt: now() };
  await db.put('analyses', full as AnalysisRecord);
  emitChange(['analyses']);
  return full;
}

export async function deleteAnalysesForSource(sourceId: string): Promise<void> {
  const db = await getDB();
  const keys = await db.getAllKeysFromIndex('analyses', 'sourceId', sourceId);
  await hardDelete('analyses', keys);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const db = await getDB();
  return (await db.get('meta', key))?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await getDB();
  await db.put('meta', { key, value });
  emitChange(['meta']);
}
