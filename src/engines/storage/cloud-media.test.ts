import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@/lib/util';
import {
  CLOUD_REMOVALS_META,
  dropCloudMediaRemovals,
  flushCloudMediaRemovals,
  forgetCloudCopiesOf,
  markCloudCopy,
  pendingCloudMediaRemovals,
  queueCloudMediaRemoval,
  setCloudMediaRemover,
} from './cloud-media';
import { DB_NAME, closeDatabaseForTests, getMeta, getRecord } from './db';
import { addSource, createProject, deleteProject, deleteSource, duplicateProject } from './library';

const USER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b0';

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await deleteDB(DB_NAME);
}

let undoRemover: (() => void) | null = null;

beforeEach(async () => {
  await resetDatabase();
});

afterEach(async () => {
  undoRemover?.();
  undoRemover = null;
  // Let a fire-and-forget flush from deleteSource finish before the database goes away.
  await flushCloudMediaRemovals();
  await resetDatabase();
});

async function sourceWithCloudCopy(userId = USER) {
  const project = await createProject({ title: 'Hype Boy' });
  const blobKey = `blob-${newId()}`;
  const source = await addSource({
    projectId: project.id,
    kind: 'local',
    role: 'reference',
    title: 'hype-boy.mp4',
    mime: 'video/mp4',
    storage: 'none',
    blobKey,
  });
  await markCloudCopy(blobKey, `${userId}/${blobKey}`);
  return { project, source, blobKey, path: `${userId}/${blobKey}` };
}

describe('deleting a source removes its cloud copy', () => {
  it('queues the cloud path and hands it to the registered remover', async () => {
    const remover = vi.fn(async (paths: readonly string[]) => paths);
    undoRemover = setCloudMediaRemover(remover);
    const { source, path } = await sourceWithCloudCopy();

    await deleteSource(source.id);
    await flushCloudMediaRemovals();

    expect(remover).toHaveBeenCalledWith([path]);
    expect(await pendingCloudMediaRemovals()).toEqual([]);
  });

  it('keeps the path queued while nobody can remove it, and removes it later', async () => {
    const { source, path } = await sourceWithCloudCopy();
    await deleteSource(source.id);
    await flushCloudMediaRemovals();
    expect(await getMeta(CLOUD_REMOVALS_META)).toEqual([path]);

    // Signed in later: the remover only handles its own account's paths.
    const remover = vi.fn(async (paths: readonly string[]) => paths.filter((p) => p.startsWith(`${USER}/`)));
    undoRemover = setCloudMediaRemover(remover);
    await queueCloudMediaRemoval(`${OTHER}/someone-else`);
    const result = await flushCloudMediaRemovals();

    expect(result).toEqual({ removed: 1, remaining: 1 });
    expect(await pendingCloudMediaRemovals()).toEqual([`${OTHER}/someone-else`]);
  });

  it('keeps the path queued when the remover fails', async () => {
    undoRemover = setCloudMediaRemover(async () => {
      throw new Error('offline');
    });
    const { source, path } = await sourceWithCloudCopy();
    await deleteSource(source.id);
    await flushCloudMediaRemovals();
    expect(await pendingCloudMediaRemovals()).toEqual([path]);
  });

  it('does not touch the cloud copy while a duplicated project still uses it', async () => {
    const remover = vi.fn(async (paths: readonly string[]) => paths);
    undoRemover = setCloudMediaRemover(remover);
    const { project, source, path } = await sourceWithCloudCopy();
    const copy = await duplicateProject(project.id, '(copy)');
    expect(copy).toBeDefined();

    await deleteSource(source.id);
    await flushCloudMediaRemovals();
    expect(remover).not.toHaveBeenCalled();

    // Deleting the last user of the copy removes it.
    await deleteProject(copy!.id);
    await flushCloudMediaRemovals();
    expect(remover).toHaveBeenCalledWith([path]);
  });

  it('queues nothing for a source without a cloud copy', async () => {
    const remover = vi.fn(async (paths: readonly string[]) => paths);
    undoRemover = setCloudMediaRemover(remover);
    const project = await createProject({ title: 'Local only' });
    const source = await addSource({ projectId: project.id, kind: 'local', role: 'reference', title: 'a.mp4', storage: 'none', blobKey: 'k1' });
    await deleteSource(source.id);
    await flushCloudMediaRemovals();
    expect(remover).not.toHaveBeenCalled();
    expect(await pendingCloudMediaRemovals()).toEqual([]);
  });
});

describe('cloud copy bookkeeping', () => {
  it('marks and clears every source that shares the blob', async () => {
    const { project, source, blobKey, path } = await sourceWithCloudCopy();
    const copy = await duplicateProject(project.id, '(copy)');
    await markCloudCopy(blobKey, path);
    const original = await getRecord('sources', source.id);
    expect(original?.cloudPath).toBe(path);
    expect(typeof original?.cloudUploadedAt).toBe('number');
    expect(copy?.primarySourceId && (await getRecord('sources', copy.primarySourceId))?.cloudPath).toBe(path);

    await markCloudCopy(blobKey, null);
    expect((await getRecord('sources', source.id))?.cloudPath).toBeUndefined();
  });

  it('forgets only the deleted account’s copies and can drop its queued paths', async () => {
    const mine = await sourceWithCloudCopy(USER);
    const theirs = await sourceWithCloudCopy(OTHER);
    await queueCloudMediaRemoval(`${USER}/x`);
    await queueCloudMediaRemoval(`${OTHER}/y`);

    expect(await forgetCloudCopiesOf(USER)).toBe(1);
    await dropCloudMediaRemovals((p) => p.startsWith(`${USER}/`));

    expect((await getRecord('sources', mine.source.id))?.cloudPath).toBeUndefined();
    expect((await getRecord('sources', theirs.source.id))?.cloudPath).toBe(theirs.path);
    expect(await pendingCloudMediaRemovals()).toEqual([`${OTHER}/y`]);
  });
});
