import type { SourceRecord } from '@/lib/types';
import { now } from '@/lib/util';
import { getMeta, listRecords, patchRecord, setMeta } from './db';

/**
 * Bookkeeping for cloud copies of videos, on the storage side.
 *
 * A source with `cloudPath` has a copy in the user's private bucket. When the last live
 * source that points at that copy is deleted on this device, the copy has to go too.
 * The deletion may happen offline or while nobody is signed in, so the object path is
 * queued in `meta` first and removed whenever a remover is registered (the cloud-sync
 * runtime registers one while an account is signed in). The queue survives reloads.
 *
 * Nothing here talks to the network: the remover is injected.
 */

export const CLOUD_REMOVALS_META = 'cloud:media-removals';

/**
 * Removes the given object paths from the cloud. Resolves to the paths that are handled
 * (removed, or known to be gone); anything not returned stays queued for a later try.
 */
export type CloudMediaRemover = (paths: readonly string[]) => Promise<readonly string[]>;

let remover: CloudMediaRemover | null = null;
/** Serialises read-modify-write of the queue. */
let metaChain: Promise<unknown> = Promise.resolve();
/** Serialises flushes so one path is never sent twice at the same time. */
let flushChain: Promise<unknown> = Promise.resolve();

function withQueue<T>(task: (queue: string[]) => Promise<{ next: string[] | null; result: T }>): Promise<T> {
  const run = metaChain.then(async () => {
    const stored = await getMeta<unknown>(CLOUD_REMOVALS_META);
    const queue = Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : [];
    const { next, result } = await task(queue);
    if (next) await setMeta(CLOUD_REMOVALS_META, next);
    return result;
  });
  metaChain = run.catch(() => undefined);
  return run;
}

/** Registers (or with null, clears) the function that removes cloud objects. Returns an undo. */
export function setCloudMediaRemover(fn: CloudMediaRemover | null): () => void {
  remover = fn;
  return () => {
    if (remover === fn) remover = null;
  };
}

export function pendingCloudMediaRemovals(): Promise<string[]> {
  return withQueue(async (queue) => ({ next: null, result: [...queue] }));
}

export function queueCloudMediaRemoval(path: string): Promise<void> {
  return withQueue(async (queue) => ({ next: queue.includes(path) ? null : [...queue, path], result: undefined }));
}

/** Forgets queued paths without removing them (e.g. after the whole account was deleted). */
export function dropCloudMediaRemovals(match: (path: string) => boolean): Promise<void> {
  return withQueue(async (queue) => {
    const next = queue.filter((path) => !match(path));
    return { next: next.length === queue.length ? null : next, result: undefined };
  });
}

/**
 * Hands the queue to the registered remover and keeps whatever it did not handle.
 * Never rejects: a failure leaves the queue as it was. Without a remover it does nothing.
 */
export function flushCloudMediaRemovals(): Promise<{ removed: number; remaining: number }> {
  const run = flushChain.then(async () => {
    const fn = remover;
    const queue = await pendingCloudMediaRemovals();
    if (!fn || queue.length === 0) return { removed: 0, remaining: queue.length };
    let handled: readonly string[] = [];
    try {
      handled = await fn(queue);
    } catch {
      handled = [];
    }
    const done = new Set(handled);
    return withQueue(async (current) => {
      const next = current.filter((path) => !done.has(path));
      return {
        next: next.length === current.length ? null : next,
        result: { removed: current.length - next.length, remaining: next.length },
      };
    });
  });
  flushChain = run.catch(() => undefined);
  return run.catch(() => ({ removed: 0, remaining: -1 }));
}

/**
 * Called by `deleteSource` before the source is tombstoned: queues its cloud copy unless
 * another live source still points at the same object (after "Duplicate project").
 * Returns true when something was queued.
 */
export async function queueCloudCopyOfDeletedSource(source: SourceRecord): Promise<boolean> {
  const path = source.cloudPath;
  if (!path) return false;
  const others = await listRecords('sources');
  if (others.some((other) => other.id !== source.id && other.cloudPath === path)) return false;
  await queueCloudMediaRemoval(path);
  return true;
}

/**
 * Records (or with null, clears) the cloud copy on every live source that uses `blobKey`,
 * so a duplicated project knows about the same copy and deleting one of them keeps it.
 */
export async function markCloudCopy(blobKey: string, cloudPath: string | null): Promise<number> {
  const sources = (await listRecords('sources')).filter((source) => source.blobKey === blobKey);
  const at = now();
  for (const source of sources) {
    await patchRecord('sources', source.id, cloudPath ? { cloudPath, cloudUploadedAt: at } : { cloudPath: undefined, cloudUploadedAt: undefined });
  }
  return sources.length;
}

/** Clears `cloudPath` on sources whose copy belonged to `userId` (after that account was deleted). */
export async function forgetCloudCopiesOf(userId: string): Promise<number> {
  const prefix = `${userId}/`;
  const sources = (await listRecords('sources')).filter((source) => source.cloudPath?.startsWith(prefix));
  for (const source of sources) await patchRecord('sources', source.id, { cloudPath: undefined, cloudUploadedAt: undefined });
  return sources.length;
}
