import type { IDBPDatabase } from 'idb';
import { opfsStore, removeBlob } from '@/engines/storage/blob-store';
import {
  deleteAnalysesForSource,
  emitChange,
  getDB,
  getMeta,
  hardDelete,
  listAllRecords,
  setMeta,
  subscribeToChanges,
} from '@/engines/storage/db';
import type { Settings, SourceRecord, SyncedStoreName, SyncedStores } from '@/lib/types';
import type { LocalAdapter, LocalBlobLocation } from './types';
import { isValidBlobKey } from './validation';

export interface IndexedDbLocalAdapterDeps {
  /** Current settings object (the app keeps it in its own store). */
  getSettings: () => Settings;
  /** Replace the settings with a pulled object. Must NOT bump `updatedAt`. */
  applySettings: (settings: Settings) => void;
  /** Optional: lets the engine notice settings changes without the app calling `schedule()`. */
  subscribeSettings?: (listener: () => void) => () => void;
}

interface FreedMedia {
  sourceId: string;
  blobKey: string;
  storage: 'opfs' | 'idb';
}

/**
 * A source deleted on another device: free what this device kept for it, like
 * `deleteSource` does for a local deletion — the media bytes (unless another live
 * source still points at the same blob, e.g. after "duplicate project") and the
 * recomputable analysis caches. Best effort: a failure leaves an orphan, never an error.
 */
async function releaseDeletedSourceMedia(freed: readonly FreedMedia[]): Promise<void> {
  let live: SourceRecord[] = [];
  try {
    live = (await listAllRecords('sources')).filter((source) => source.deletedAt == null);
  } catch {
    return; // cannot tell whether the bytes are shared: keep them
  }
  for (const item of freed) {
    await deleteAnalysesForSource(item.sourceId).catch(() => undefined);
    if (live.some((source) => source.blobKey === item.blobKey)) continue;
    await removeBlob(item.storage, item.blobKey);
  }
}

/**
 * The device side of sync, on top of the app's IndexedDB layer.
 * It adds no schema: records live in the existing stores, sync bookkeeping in `meta`.
 */
export function createIndexedDbLocalAdapter(deps: IndexedDbLocalAdapterDeps): LocalAdapter {
  return {
    listAll: (store) => listAllRecords(store),

    async get<S extends SyncedStoreName>(store: S, id: string): Promise<SyncedStores[S] | undefined> {
      // Not `getRecord`: sync has to see tombstones too.
      const db = (await getDB()) as unknown as IDBPDatabase;
      return (await db.get(store, id)) as SyncedStores[S] | undefined;
    },

    async mergeMany<S extends SyncedStoreName>(
      store: S,
      ids: readonly string[],
      merge: (id: string, local: SyncedStores[S] | undefined) => SyncedStores[S] | null,
    ): Promise<number> {
      if (ids.length === 0) return 0;
      const db = (await getDB()) as unknown as IDBPDatabase;
      const tx = db.transaction(store, 'readwrite');
      let written = 0;
      const freed: FreedMedia[] = [];
      try {
        for (const id of ids) {
          const current = (await tx.store.get(id)) as SyncedStores[S] | undefined;
          const next = merge(id, current);
          if (next) {
            // Stored as given: pulled records keep the timestamps they were written with.
            await tx.store.put(next);
            written += 1;
            if (store === 'sources' && current && current.deletedAt == null && next.deletedAt != null) {
              const source = current as SourceRecord;
              if (source.blobKey && (source.storage === 'opfs' || source.storage === 'idb')) {
                freed.push({ sourceId: source.id, blobKey: source.blobKey, storage: source.storage });
              }
            }
          }
        }
        await tx.done;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* already finished or aborted */
        }
        await tx.done.catch(() => undefined);
        throw error;
      }
      if (written > 0) emitChange([store]);
      if (freed.length > 0) await releaseDeletedSourceMedia(freed);
      return written;
    },

    getMeta: <T>(key: string) => getMeta<T>(key),
    setMeta: (key, value) => setMeta(key, value),
    deleteMeta: (keys) => hardDelete('meta', keys),

    getSettings: () => deps.getSettings(),
    applySettings: (settings) => deps.applySettings(settings),

    async hasLocalBlob(blobKey: string): Promise<LocalBlobLocation | null> {
      if (!isValidBlobKey(blobKey)) return null;
      try {
        if (await opfsStore.get(blobKey)) return 'opfs';
      } catch {
        /* OPFS not available here */
      }
      try {
        const db = await getDB();
        if ((await db.getKey('blobs', blobKey)) !== undefined) return 'idb';
      } catch {
        /* treated as "not here" */
      }
      return null;
    },

    subscribe(listener) {
      const offStores = subscribeToChanges(listener);
      const offSettings = deps.subscribeSettings?.(() => listener(['settings']));
      return () => {
        offStores();
        offSettings?.();
      };
    },
  };
}
