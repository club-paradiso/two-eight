import { emitChange, getDB } from '@/engines/storage/db';

/**
 * The `analyses` store is a recomputable cache (waveform peaks, detected beats, pose
 * sequences, motion, comparisons), not user data and never synced, so the settings
 * screen reads and clears it directly. `db.ts` has per-source deletion only.
 */

export async function countAnalysisCache(): Promise<number> {
  const db = await getDB();
  return db.count('analyses');
}

/** Removes every cached analysis. Returns how many records were removed. */
export async function clearAnalysisCache(): Promise<number> {
  const db = await getDB();
  const tx = db.transaction('analyses', 'readwrite');
  const removed = await tx.store.count();
  await tx.store.clear();
  await tx.done;
  emitChange(['analyses']);
  return removed;
}
