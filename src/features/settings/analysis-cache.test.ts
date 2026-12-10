import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabaseForTests, getDB, getAnalysis, putAnalysis, subscribeToChanges, type StoreName } from '@/engines/storage/db';
import { clearAnalysisCache, countAnalysisCache } from './analysis-cache';

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase('two-eight');
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

describe('analysis cache', () => {
  beforeEach(resetDatabase);
  afterEach(closeDatabaseForTests);

  it('counts and clears every cached analysis, and only those', async () => {
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'waveform', version: 1, data: [1, 2, 3] });
    await putAnalysis({ sourceId: 's1', projectId: 'p1', kind: 'pose', version: 1, data: {} });
    await putAnalysis({ sourceId: 's2', projectId: 'p2', kind: 'beats', version: 1, data: {} });
    const db = await getDB();
    await db.put('projects', { id: 'p1', createdAt: 1, updatedAt: 1, title: 'Keep me', tags: [], status: 'new', favorite: false, notes: '' });

    expect(await countAnalysisCache()).toBe(3);

    const changed: StoreName[][] = [];
    const off = subscribeToChanges((stores) => changed.push([...stores]));
    const removed = await clearAnalysisCache();
    off();

    expect(removed).toBe(3);
    expect(await countAnalysisCache()).toBe(0);
    expect(await getAnalysis('s1', 'waveform')).toBeUndefined();
    // User data is untouched.
    expect((await db.get('projects', 'p1'))?.title).toBe('Keep me');
    // Open screens are told to re-read.
    expect(changed).toContainEqual(['analyses']);
  });

  it('reports zero when there is nothing to clear', async () => {
    expect(await clearAnalysisCache()).toBe(0);
  });
});
