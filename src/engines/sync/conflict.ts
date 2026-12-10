import type { SyncedRecord } from '@/lib/types';

/**
 * Conflict policy — the one rule every device and the server apply.
 *
 *   1. Record-level last-writer-wins on the client clock (`updatedAt`, ms).
 *      No field-level merging: the newer record replaces the older one whole.
 *   2. Exact tie: a tombstone (`deletedAt` set) beats a live record, so a deletion
 *      is never undone by an edit made in the same millisecond.
 *   3. Any other exact tie: the remote copy wins. The server keeps the row it
 *      already has on a tie (see push_records in supabase/migrations), so "remote"
 *      means the same row for every device and they all converge on it.
 *
 * Deletions travel as tombstones; a record never simply disappears.
 *
 * Known limit of client-clock LWW: a device whose clock runs behind loses against a
 * device whose clock runs ahead, even when its edit was made later in real time.
 */

interface Versioned {
  updatedAt: number;
  deletedAt?: number | null;
}

export type ConflictDecision = 'take-remote' | 'keep-local';

const isTombstone = (record: Versioned): boolean => record.deletedAt != null;

/** Decides what a device does with a row it pulled. */
export function resolveConflict<T extends SyncedRecord>(local: T | undefined, remote: T): ConflictDecision {
  if (!local) return 'take-remote';
  if (remote.updatedAt > local.updatedAt) return 'take-remote';
  if (remote.updatedAt < local.updatedAt) return 'keep-local';
  if (isTombstone(local) && !isTombstone(remote)) return 'keep-local';
  return 'take-remote';
}

/**
 * The server-side half of the same rule: does an incoming write replace the stored row?
 * Mirrors the `on conflict ... where` clause of `public.push_records`; the in-memory
 * test remote uses this function so the two cannot drift apart unnoticed.
 */
export function remoteAccepts(stored: Versioned | undefined, incoming: Versioned): boolean {
  if (!stored) return true;
  if (incoming.updatedAt > stored.updatedAt) return true;
  if (incoming.updatedAt < stored.updatedAt) return false;
  return isTombstone(incoming) && !isTombstone(stored);
}
