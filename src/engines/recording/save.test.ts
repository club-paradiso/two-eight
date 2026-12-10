import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idbStore, loadBlob } from '@/engines/storage/blob-store';
import { closeDatabaseForTests, DB_NAME, getRecord } from '@/engines/storage/db';
import { createProject } from '@/engines/storage/library';
import { SaveRecordingError } from './errors';
import { closeJournalForTests, idbRecordingJournal, JOURNAL_DB_NAME } from './journal';
import { discardRecording, saveRecording, type SavableRecording } from './save';

async function reset(): Promise<void> {
  await closeDatabaseForTests();
  await deleteDB(DB_NAME);
  await closeJournalForTests();
  await deleteDB(JOURNAL_DB_NAME);
}

beforeEach(reset);
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const take = (bytes = 'fake webm bytes'): SavableRecording => ({
  blob: new Blob([bytes], { type: 'video/webm;codecs=vp8,opus' }),
  mime: 'video/webm;codecs=vp8,opus',
  durationSec: 3.02,
  width: 1280,
  height: 720,
  hasAudio: true,
  startedAt: new Date(2026, 11, 9, 20, 15, 0).getTime(),
  journalId: null,
});

describe('saveRecording', () => {
  it('stores the bytes (IndexedDB in node) and adds a practice recording source', async () => {
    const project = await createProject({ title: 'Hype Boy' });
    const source = await saveRecording(take(), {
      projectId: project.id,
      referenceSourceId: 'ref-1',
      alignOffsetSec: -12.25,
      mirrored: true,
      title: '연습 1',
    }, { probe: null, journal: null });

    expect(source).toMatchObject({
      projectId: project.id,
      kind: 'recording',
      role: 'practice',
      title: '연습 1',
      fileName: '연습 1_2026-12-09_20-15-00.webm',
      mime: 'video/webm;codecs=vp8,opus',
      sizeBytes: 15,
      storage: 'idb',
      durationSec: 3.02,
      width: 1280,
      height: 720,
      hasAudio: true,
      referenceSourceId: 'ref-1',
      alignOffsetSec: -12.25,
      alignOrigin: 'capture',
      recordedMirrored: true,
    });
    expect(source.blobKey).toBe(`rec-${source.id}`);
    expect(await getRecord('sources', source.id)).toEqual(source);
    const blob = await loadBlob(source.storage, source.blobKey);
    expect(await blob?.text()).toBe('fake webm bytes');
    // A recording never becomes the project's primary (reference) source.
    expect((await getRecord('projects', project.id))?.primarySourceId).toBeUndefined();
  });

  it('prefers what the file itself says when a probe is available', async () => {
    const project = await createProject({ title: 'P' });
    const source = await saveRecording({ ...take(), durationSec: null, width: 1280, height: 720 }, { projectId: project.id, mirrored: false, title: 't' }, {
      journal: null,
      probe: async () => ({ ok: true, width: 720, height: 1280, hasAudio: false, durationSec: 4.5, thumbnail: 'data:image/jpeg;base64,AA' }),
    });
    expect(source).toMatchObject({ width: 720, height: 1280, hasAudio: false, durationSec: 4.5, thumbnailUrl: 'data:image/jpeg;base64,AA' });
    expect(source.alignOffsetSec).toBeUndefined();
    expect(source.alignOrigin).toBeUndefined();
  });

  it('removes the crash-journal copy once saved', async () => {
    const project = await createProject({ title: 'P' });
    await idbRecordingJournal.begin({ id: 'j1', mime: 'video/webm', startedAt: 1, context: {} });
    await idbRecordingJournal.append('j1', 0, new Blob(['x']));
    await saveRecording({ ...take(), journalId: 'j1' }, { projectId: project.id, mirrored: false, title: 't' }, { probe: null, journal: idbRecordingJournal });
    expect(await idbRecordingJournal.list()).toEqual([]);

    await idbRecordingJournal.begin({ id: 'j2', mime: 'video/webm', startedAt: 1, context: {} });
    await discardRecording({ journalId: 'j2' }, idbRecordingJournal);
    expect(await idbRecordingJournal.list()).toEqual([]);
  });

  it('rejects an empty take', async () => {
    await expect(saveRecording({ ...take(''), blob: new Blob([]) }, { projectId: 'p', mirrored: false, title: 't' }, { probe: null, journal: null })).rejects.toMatchObject({
      code: 'empty',
    });
  });

  it('maps a full disk to `storage-full` and leaves nothing behind', async () => {
    const project = await createProject({ title: 'P' });
    vi.spyOn(idbStore, 'put').mockRejectedValueOnce(Object.assign(new Error('quota'), { name: 'QuotaExceededError' }));
    const error = await saveRecording(take(), { projectId: project.id, mirrored: false, title: 't' }, { probe: null, journal: null }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveRecordingError);
    expect((error as SaveRecordingError).code).toBe('storage-full');
    expect(await idbStore.list()).toEqual([]);
  });

  it('removes the stored bytes when writing the record fails', async () => {
    const library = await import('@/engines/storage/library');
    const project = await createProject({ title: 'P' });
    vi.spyOn(library, 'addSource').mockRejectedValueOnce(Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' }));
    const error = await saveRecording(take(), { projectId: project.id, mirrored: false, title: 't' }, { probe: null, journal: null }).catch((e: unknown) => e);
    expect((error as SaveRecordingError).code).toBe('storage-full');
    expect(await idbStore.list()).toEqual([]);
  });

  it('maps an abort to `aborted`', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(saveRecording(take(), { projectId: 'p', mirrored: false, title: 't', signal: controller.signal }, { probe: null, journal: null })).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(await idbStore.list()).toEqual([]);
  });
});
