import { idbStore, opfsStore } from '@/engines/storage/blob-store';
import type { BlobEntry } from './storage-logic';

/**
 * What the two blob stores actually hold, by key. Returns null when neither could be
 * listed, so callers fall back to recorded sizes instead of calling every file missing.
 */
export async function loadBlobInventory(): Promise<Map<string, BlobEntry> | null> {
  const inventory = new Map<string, BlobEntry>();
  let listed = false;
  try {
    for (const entry of await opfsStore.list()) inventory.set(entry.key, { location: 'opfs', sizeBytes: entry.sizeBytes });
    listed = true;
  } catch {
    /* OPFS unavailable: IndexedDB may still answer */
  }
  try {
    for (const entry of await idbStore.list()) {
      if (!inventory.has(entry.key)) inventory.set(entry.key, { location: 'idb', sizeBytes: entry.sizeBytes });
    }
    listed = true;
  } catch {
    /* IndexedDB unavailable */
  }
  return listed ? inventory : null;
}
