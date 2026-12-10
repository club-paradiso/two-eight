import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW, type PracticeSession, type SourceRecord } from '@/lib/types';
import { newId } from '@/lib/util';
import { loadBlob, saveBlob } from './blob-store';
import {
  DB_NAME,
  closeDatabaseForTests,
  getAnalysis,
  getDB,
  getMeta,
  getRecord,
  listAllRecords,
  listByIndex,
  listRecords,
  putAnalysis,
  setMeta,
} from './db';
import {
  MIN_SESSION_ACTIVE_SEC,
  addBookmark,
  addKeyFrame,
  addSection,
  addSource,
  createCollection,
  createProject,
  deleteBeatGrid,
  deleteBookmarks,
  deleteCollection,
  deleteKeyFrames,
  deleteProject,
  deleteSections,
  deleteSource,
  duplicateProject,
  handleMetaKey,
  isBlobShared,
  nextSectionColor,
  saveBeatGrid,
  saveSession,
  saveSourceView,
  setSourceView,
  toggleInCollection,
  updateProject,
  updateSection,
  updateSource,
} from './library';

const T0 = 1_700_000_000_000;

async function resetDatabase(): Promise<void> {
  await closeDatabaseForTests();
  await deleteDB(DB_NAME);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  await resetDatabase();
});

afterEach(async () => {
  vi.useRealTimers();
  await resetDatabase();
});

/** A project with one local source whose bytes are stored on this device. */
async function projectWithLocalVideo(text = 'video-bytes') {
  const project = await createProject({ title: 'Hype Boy' });
  const blobKey = `blob-${newId()}`;
  const stored = await saveBlob(blobKey, new Blob([text], { type: 'video/mp4' }));
  const source = await addSource({
    projectId: project.id,
    kind: 'local',
    role: 'reference',
    title: 'hype-boy.mp4',
    mime: 'video/mp4',
    storage: stored.location,
    blobKey,
  });
  return { project, source };
}

function youtubeSource(projectId: string, extra: Partial<SourceRecord> = {}) {
  return addSource({
    projectId,
    kind: 'youtube',
    role: 'mirrored',
    title: 'Mirrored practice',
    youtubeId: 'dQw4w9WgXcQ',
    thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    ...extra,
  });
}

function session(projectId: string, sourceId: string, extra: Partial<PracticeSession> = {}): PracticeSession {
  return {
    id: newId(),
    projectId,
    sourceId,
    startedAt: T0,
    endedAt: T0 + 60_000,
    activeSec: 30,
    mode: 'watch',
    loopsCompleted: 0,
    rateSeconds: { '1': 30 },
    sections: {},
    createdAt: T0,
    updatedAt: T0,
    ...extra,
  };
}

async function blobText(source: SourceRecord): Promise<string | null> {
  const blob = await loadBlob(source.storage, source.blobKey);
  return blob ? blob.text() : null;
}

describe('projects', () => {
  it('createProject trims input, fills honest defaults and persists', async () => {
    const project = await createProject({ title: '  Supernova  ', songTitle: ' Supernova ', artist: '   ' });
    expect(project).toMatchObject({
      title: 'Supernova',
      songTitle: 'Supernova',
      tags: [],
      status: 'new',
      favorite: false,
      notes: '',
      createdAt: T0,
      updatedAt: T0,
    });
    expect(project.artist).toBeUndefined();
    expect(project.demo).toBeUndefined();
    expect(project.difficulty).toBeUndefined();
    expect(await getRecord('projects', project.id)).toEqual(project);
  });

  it('createProject falls back to "Untitled" and only marks demos when asked', async () => {
    expect((await createProject({ title: '   ' })).title).toBe('Untitled');
    expect((await createProject({ title: 'Demo', demo: true })).demo).toBe(true);
    expect((await createProject({ title: 'Real', demo: false })).demo).toBeUndefined();
  });

  it('updateProject patches and bumps updatedAt; missing projects return undefined', async () => {
    const project = await createProject({ title: 'A' });
    vi.setSystemTime(T0 + 1_000);
    const updated = await updateProject(project.id, { favorite: true, notes: 'left foot first' });
    expect(updated).toMatchObject({ id: project.id, favorite: true, notes: 'left foot first', updatedAt: T0 + 1_000 });
    expect(await updateProject('missing', { favorite: true })).toBeUndefined();
  });
});

describe('sources', () => {
  it('makes the first non-recording source primary and borrows its thumbnail', async () => {
    const project = await createProject({ title: 'A' });
    const yt = await youtubeSource(project.id);
    const reloaded = await getRecord('projects', project.id);
    expect(reloaded?.primarySourceId).toBe(yt.id);
    expect(reloaded?.thumbnail).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');

    const second = await youtubeSource(project.id, { youtubeId: 'aaaaaaaaaaa', thumbnailUrl: 'https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg' });
    const after = await getRecord('projects', project.id);
    expect(after?.primarySourceId).toBe(yt.id);
    expect(after?.thumbnail).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(second.id).not.toBe(yt.id);
  });

  it('never makes a recording primary', async () => {
    const project = await createProject({ title: 'A' });
    const recording = await addSource({ projectId: project.id, kind: 'recording', role: 'practice', title: 'Take 1' });
    expect((await getRecord('projects', project.id))?.primarySourceId).toBeUndefined();
    const local = await addSource({ projectId: project.id, kind: 'local', role: 'reference', title: 'ref.mp4' });
    expect((await getRecord('projects', project.id))?.primarySourceId).toBe(local.id);
    expect(recording.id).not.toBe(local.id);
  });

  it('keeps an existing project thumbnail', async () => {
    const project = await createProject({ title: 'A' });
    await updateProject(project.id, { thumbnail: 'data:image/jpeg;base64,AAAA' });
    await youtubeSource(project.id);
    expect((await getRecord('projects', project.id))?.thumbnail).toBe('data:image/jpeg;base64,AAAA');
  });

  it('honours a caller-provided id and stamps timestamps', async () => {
    const project = await createProject({ title: 'A' });
    const source = await addSource({ id: 'fixed-id', projectId: project.id, kind: 'local', role: 'reference', title: 'x' });
    expect(source).toMatchObject({ id: 'fixed-id', createdAt: T0, updatedAt: T0 });
    expect(await getRecord('sources', 'fixed-id')).toEqual(source);
  });

  it('updateSource and setSourceView merge onto DEFAULT_VIEW and earlier view changes', async () => {
    const project = await createProject({ title: 'A' });
    const source = await addSource({ projectId: project.id, kind: 'local', role: 'reference', title: 'x' });
    expect((await updateSource(source.id, { title: 'renamed' }))?.title).toBe('renamed');
    const mirrored = await setSourceView(source.id, { mirror: true });
    expect(mirrored?.view).toEqual({ ...DEFAULT_VIEW, mirror: true });
    const zoomed = await setSourceView(source.id, { zoom: 2, rotation: 90 });
    expect(zoomed?.view).toEqual({ ...DEFAULT_VIEW, mirror: true, zoom: 2, rotation: 90 });
    expect(await setSourceView('missing', { mirror: true })).toBeUndefined();
  });

  it('saveSourceView stores the whole view and ignores missing sources', async () => {
    const project = await createProject({ title: 'A' });
    const source = await addSource({ projectId: project.id, kind: 'local', role: 'reference', title: 'x' });
    await setSourceView(source.id, { mirror: true, zoom: 2 });
    const saved = await saveSourceView(source.id, { ...DEFAULT_VIEW, rotation: 270 });
    expect(saved?.view).toEqual({ ...DEFAULT_VIEW, rotation: 270 });
    expect((await getRecord('sources', source.id))?.view).toEqual({ ...DEFAULT_VIEW, rotation: 270 });
    expect(await saveSourceView('missing', DEFAULT_VIEW)).toBeUndefined();
  });
});

describe('sections', () => {
  it('cycles colours through the palette', () => {
    const fake = (n: number) => Array.from({ length: n }, () => ({}) as never);
    expect(nextSectionColor([])).toBe('lime');
    expect(nextSectionColor(fake(1))).toBe('sky');
    expect(nextSectionColor(fake(7))).toBe('sand');
    expect(nextSectionColor(fake(8))).toBe('lime');
    expect(nextSectionColor(fake(9))).toBe('sky');
  });

  it('addSection fills defaults and picks the next colour', async () => {
    const existing = [
      await addSection({ projectId: 'p', sourceId: 's', name: 'Intro', startSec: 0, endSec: 8 }),
      await addSection({ projectId: 'p', sourceId: 's', name: 'Verse', startSec: 8, endSec: 16, color: 'rose', kind: 'verse', origin: 'suggested' }),
    ];
    expect(existing[0]).toMatchObject({ kind: 'custom', origin: 'manual', color: 'lime', createdAt: T0, updatedAt: T0 });
    expect(existing[1]).toMatchObject({ kind: 'verse', origin: 'suggested', color: 'rose' });
    const third = await addSection({ projectId: 'p', sourceId: 's', name: 'Chorus', startSec: 16, endSec: 24 }, existing);
    expect(third.color).toBe('coral');
    expect((await listByIndex('sections', 'sourceId', 's')).map((s) => s.name).sort()).toEqual(['Chorus', 'Intro', 'Verse']);
  });

  it('addSection normalises reversed and negative ranges so that 0 ≤ start ≤ end', async () => {
    const reversed = await addSection({ projectId: 'p', sourceId: 's', name: 'r', startSec: 20, endSec: 12 });
    expect([reversed.startSec, reversed.endSec]).toEqual([12, 20]);
    const negativeStart = await addSection({ projectId: 'p', sourceId: 's', name: 'n', startSec: -3, endSec: 5 });
    expect([negativeStart.startSec, negativeStart.endSec]).toEqual([0, 5]);
    const allNegative = await addSection({ projectId: 'p', sourceId: 's', name: 'x', startSec: -5, endSec: -2 });
    expect(allNegative.startSec).toBe(0);
    expect(allNegative.endSec).toBeGreaterThanOrEqual(allNegative.startSec);
  });

  it('updateSection patches; deleteSections leaves tombstones', async () => {
    const a = await addSection({ projectId: 'p', sourceId: 's', name: 'A', startSec: 0, endSec: 8 });
    const b = await addSection({ projectId: 'p', sourceId: 's', name: 'B', startSec: 8, endSec: 16 });
    expect((await updateSection(a.id, { completed: true, selfConfidence: 4 }))?.completed).toBe(true);
    await deleteSections([a.id, b.id]);
    expect(await listByIndex('sections', 'sourceId', 's')).toEqual([]);
    const all = await listAllRecords('sections');
    expect(all).toHaveLength(2);
    expect(all.every((s) => s.deletedAt === T0)).toBe(true);
  });
});

describe('bookmarks, key frames and beat grids', () => {
  it('adds and soft-deletes bookmarks', async () => {
    const bookmark = await addBookmark({ projectId: 'p', sourceId: 's', timeSec: 12.5, label: 'Turn' });
    expect(bookmark).toMatchObject({ timeSec: 12.5, label: 'Turn', createdAt: T0, updatedAt: T0 });
    expect(await listByIndex('bookmarks', 'sourceId', 's')).toEqual([bookmark]);
    await deleteBookmarks([bookmark.id]);
    expect(await listByIndex('bookmarks', 'sourceId', 's')).toEqual([]);
    expect((await listAllRecords('bookmarks'))[0]?.deletedAt).toBe(T0);
  });

  it('adds and soft-deletes key frames', async () => {
    const frame = await addKeyFrame({ projectId: 'p', sourceId: 's', timeSec: 3, origin: 'manual', label: 'Pose' });
    expect(frame).toMatchObject({ timeSec: 3, origin: 'manual', label: 'Pose' });
    expect(await getRecord('keyframes', frame.id)).toEqual(frame);
    await deleteKeyFrames([frame.id]);
    expect(await getRecord('keyframes', frame.id)).toBeUndefined();
  });

  it('keeps one beat grid per source, preserving createdAt across saves', async () => {
    const first = await saveBeatGrid({
      projectId: 'p',
      sourceId: 's',
      segments: [{ startSec: 0.5, bpm: 120 }],
      countsPerPhrase: 8,
      countOffset: 0,
      pickupCounts: 0,
      origin: 'tap',
    });
    expect(first).toMatchObject({ id: 's', createdAt: T0, updatedAt: T0 });
    vi.setSystemTime(T0 + 10_000);
    const second = await saveBeatGrid({ ...first, segments: [{ startSec: 0.5, bpm: 121 }] });
    expect(second).toMatchObject({ id: 's', createdAt: T0, updatedAt: T0 + 10_000, segments: [{ startSec: 0.5, bpm: 121 }] });
    expect(await listAllRecords('beatGrids')).toHaveLength(1);

    await deleteBeatGrid('s');
    expect(await getRecord('beatGrids', 's')).toBeUndefined();
    expect((await listAllRecords('beatGrids'))[0]).toMatchObject({ id: 's', projectId: 'p', sourceId: 's', deletedAt: T0 + 10_000 });
  });
});

describe('practice sessions', () => {
  it('does not record sessions that are too short and completed no loops', async () => {
    const project = await createProject({ title: 'A' });
    const tooShort = session(project.id, 's', { activeSec: MIN_SESSION_ACTIVE_SEC - 0.1 });
    expect(await saveSession(tooShort)).toBeUndefined();
    expect(await listRecords('sessions')).toEqual([]);
    const reloaded = await getRecord('projects', project.id);
    expect(reloaded?.status).toBe('new');
    expect(reloaded?.lastPracticedAt).toBeUndefined();
  });

  it('records short sessions that completed a loop, and sessions at the minimum length', async () => {
    const project = await createProject({ title: 'A' });
    expect(await saveSession(session(project.id, 's', { activeSec: 2, loopsCompleted: 1 }))).toBeDefined();
    expect(await saveSession(session(project.id, 's', { activeSec: MIN_SESSION_ACTIVE_SEC }))).toBeDefined();
    expect(await listRecords('sessions')).toHaveLength(2);
  });

  it('moves the project from new to learning and tracks the latest practice time', async () => {
    const project = await createProject({ title: 'A' });
    vi.setSystemTime(T0 + 120_000);
    const saved = await saveSession(session(project.id, 's', { endedAt: T0 + 60_000 }));
    expect(saved?.updatedAt).toBe(T0 + 120_000);
    let reloaded = await getRecord('projects', project.id);
    expect(reloaded?.status).toBe('learning');
    expect(reloaded?.lastPracticedAt).toBe(T0 + 60_000);

    // An older session (e.g. saved late) does not move lastPracticedAt backwards.
    await saveSession(session(project.id, 's', { startedAt: T0 - 120_000, endedAt: T0 - 60_000 }));
    reloaded = await getRecord('projects', project.id);
    expect(reloaded?.lastPracticedAt).toBe(T0 + 60_000);
  });

  it('does not downgrade a completed project', async () => {
    const project = await createProject({ title: 'A' });
    await updateProject(project.id, { status: 'completed' });
    await saveSession(session(project.id, 's'));
    expect((await getRecord('projects', project.id))?.status).toBe('completed');
  });
});

describe('collections', () => {
  it('creates, toggles membership and soft-deletes', async () => {
    const collection = await createCollection('  Warm-ups ');
    expect(collection).toMatchObject({ name: 'Warm-ups', projectIds: [] });
    expect((await createCollection('   ')).name).toBe('Untitled');

    await toggleInCollection(collection.id, 'p1');
    await toggleInCollection(collection.id, 'p2');
    expect((await getRecord('collections', collection.id))?.projectIds).toEqual(['p1', 'p2']);
    await toggleInCollection(collection.id, 'p1');
    expect((await getRecord('collections', collection.id))?.projectIds).toEqual(['p2']);

    await expect(toggleInCollection('missing', 'p1')).resolves.toBeUndefined();
    expect(await getRecord('collections', 'missing')).toBeUndefined();

    await deleteCollection(collection.id);
    expect(await getRecord('collections', collection.id)).toBeUndefined();
    expect((await listAllRecords('collections')).find((c) => c.id === collection.id)?.deletedAt).toBe(T0);
  });
});

describe('deleteSource cascade', () => {
  it('removes the source, everything annotated on it, its analyses and its bytes — and nothing else', async () => {
    const { project, source } = await projectWithLocalVideo();
    const other = await youtubeSource(project.id);
    expect((await getRecord('projects', project.id))?.primarySourceId).toBe(source.id);

    const onSource = { projectId: project.id, sourceId: source.id };
    const onOther = { projectId: project.id, sourceId: other.id };
    await addSection({ ...onSource, name: 'A', startSec: 0, endSec: 8 });
    await addSection({ ...onOther, name: 'B', startSec: 0, endSec: 8 });
    await addBookmark({ ...onSource, timeSec: 1, label: 'x' });
    await addBookmark({ ...onOther, timeSec: 1, label: 'y' });
    await addKeyFrame({ ...onSource, timeSec: 2, origin: 'manual' });
    await addKeyFrame({ ...onOther, timeSec: 2, origin: 'manual' });
    const grid = { segments: [{ startSec: 0, bpm: 100 }], countsPerPhrase: 8, countOffset: 0, pickupCounts: 0, origin: 'manual' as const };
    await saveBeatGrid({ ...onSource, ...grid });
    await saveBeatGrid({ ...onOther, ...grid });
    await putAnalysis({ ...onSource, kind: 'waveform', version: 1, data: [] });
    await putAnalysis({ ...onSource, kind: 'pose', version: 1, data: [] });
    await putAnalysis({ ...onOther, kind: 'waveform', version: 1, data: [] });
    expect(await blobText(source)).toBe('video-bytes');

    await deleteSource(source.id);

    expect(await getRecord('sources', source.id)).toBeUndefined();
    expect(await listByIndex('sections', 'sourceId', source.id)).toEqual([]);
    expect(await listByIndex('bookmarks', 'sourceId', source.id)).toEqual([]);
    expect(await listByIndex('keyframes', 'sourceId', source.id)).toEqual([]);
    expect(await getRecord('beatGrids', source.id)).toBeUndefined();
    expect(await getAnalysis(source.id, 'waveform')).toBeUndefined();
    expect(await getAnalysis(source.id, 'pose')).toBeUndefined();
    expect(await loadBlob('idb', source.blobKey)).toBeNull();
    // Tombstones remain so other devices learn about the deletion.
    const db = await getDB();
    expect(await db.getAllKeysFromIndex('sections', 'sourceId', source.id)).toHaveLength(1);
    expect((await db.get('sources', source.id))?.deletedAt).toBe(T0);

    // The other source is untouched and becomes primary.
    expect(await listByIndex('sections', 'sourceId', other.id)).toHaveLength(1);
    expect(await listByIndex('bookmarks', 'sourceId', other.id)).toHaveLength(1);
    expect(await listByIndex('keyframes', 'sourceId', other.id)).toHaveLength(1);
    expect(await getRecord('beatGrids', other.id)).toBeDefined();
    expect(await getAnalysis(other.id, 'waveform')).toBeDefined();
    expect((await getRecord('projects', project.id))?.primarySourceId).toBe(other.id);
  });

  it('clears primarySourceId when only recordings remain', async () => {
    const { project, source } = await projectWithLocalVideo();
    await addSource({ projectId: project.id, kind: 'recording', role: 'practice', title: 'Take 1', referenceSourceId: source.id });
    await deleteSource(source.id);
    const reloaded = await getRecord('projects', project.id);
    expect(reloaded).toBeDefined();
    expect(reloaded?.primarySourceId).toBeUndefined();
  });

  it('forgets the stored file handle of handle-backed sources', async () => {
    const project = await createProject({ title: 'A' });
    const source = await addSource({ projectId: project.id, kind: 'local', role: 'reference', title: 'x', storage: 'handle' });
    await setMeta(handleMetaKey(source.id), { name: 'x.mp4' });
    await deleteSource(source.id);
    expect(await getMeta(handleMetaKey(source.id))).toBeUndefined();
  });

  it('ignores unknown and already-deleted sources', async () => {
    await expect(deleteSource('missing')).resolves.toBeUndefined();
    const { source } = await projectWithLocalVideo();
    await deleteSource(source.id);
    await expect(deleteSource(source.id)).resolves.toBeUndefined();
  });
});

describe('deleteProject cascade', () => {
  it('removes sources, annotations, sessions, bytes and collection membership of that project only', async () => {
    const { project, source } = await projectWithLocalVideo();
    const yt = await youtubeSource(project.id);
    await addSection({ projectId: project.id, sourceId: source.id, name: 'A', startSec: 0, endSec: 8 });
    await addSection({ projectId: project.id, sourceId: yt.id, name: 'B', startSec: 0, endSec: 8 });
    await saveSession(session(project.id, source.id));

    const keep = await projectWithLocalVideo('other-bytes');
    await addSection({ projectId: keep.project.id, sourceId: keep.source.id, name: 'C', startSec: 0, endSec: 8 });
    await saveSession(session(keep.project.id, keep.source.id));

    const both = await createCollection('Both');
    await toggleInCollection(both.id, project.id);
    await toggleInCollection(both.id, keep.project.id);
    const only = await createCollection('Only');
    await toggleInCollection(only.id, project.id);

    await deleteProject(project.id);

    expect(await getRecord('projects', project.id)).toBeUndefined();
    expect(await listByIndex('sources', 'projectId', project.id)).toEqual([]);
    expect(await listByIndex('sections', 'projectId', project.id)).toEqual([]);
    expect(await listByIndex('sessions', 'projectId', project.id)).toEqual([]);
    expect(await loadBlob(source.storage, source.blobKey)).toBeNull();
    expect((await getRecord('collections', both.id))?.projectIds).toEqual([keep.project.id]);
    expect((await getRecord('collections', only.id))?.projectIds).toEqual([]);

    expect(await getRecord('projects', keep.project.id)).toBeDefined();
    expect(await listByIndex('sections', 'projectId', keep.project.id)).toHaveLength(1);
    expect(await listByIndex('sessions', 'projectId', keep.project.id)).toHaveLength(1);
    expect(await blobText(keep.source)).toBe('other-bytes');
  });
});

describe('duplicateProject', () => {
  it('copies metadata, sources, annotations and the grid with fresh ids, but not practice history', async () => {
    const { project, source } = await projectWithLocalVideo();
    const recording = await addSource({
      projectId: project.id,
      kind: 'recording',
      role: 'practice',
      title: 'Take 1',
      referenceSourceId: source.id,
    });
    await updateProject(project.id, { tags: ['k-pop'], notes: 'watch the arms', favorite: true, demo: true });
    await addSection({ projectId: project.id, sourceId: source.id, name: 'Chorus', startSec: 10, endSec: 20, kind: 'chorus' });
    await addBookmark({ projectId: project.id, sourceId: source.id, timeSec: 4, label: 'Spin' });
    await addKeyFrame({ projectId: project.id, sourceId: source.id, timeSec: 5, origin: 'manual' });
    await saveBeatGrid({
      projectId: project.id,
      sourceId: source.id,
      segments: [{ startSec: 0.25, bpm: 100 }],
      countsPerPhrase: 8,
      countOffset: 0,
      pickupCounts: 0,
      origin: 'manual',
    });
    await saveSession(session(project.id, source.id));
    const original = await getRecord('projects', project.id);
    expect(original?.status).toBe('learning');

    vi.setSystemTime(T0 + 5_000);
    const copy = await duplicateProject(project.id, '(copy)');
    expect(copy).toBeDefined();
    if (!copy) return;

    expect(copy.id).not.toBe(project.id);
    expect(copy).toMatchObject({
      title: 'Hype Boy (copy)',
      tags: ['k-pop'],
      notes: 'watch the arms',
      favorite: true,
      status: 'new',
      createdAt: T0 + 5_000,
      updatedAt: T0 + 5_000,
    });
    expect(copy.lastPracticedAt).toBeUndefined();
    expect(copy.demo).toBeUndefined();

    const copiedSources = await listByIndex('sources', 'projectId', copy.id);
    expect(copiedSources).toHaveLength(2);
    const copiedLocal = copiedSources.find((s) => s.kind === 'local');
    const copiedRecording = copiedSources.find((s) => s.kind === 'recording');
    expect(copiedLocal?.id).toBeDefined();
    expect(copiedLocal?.id).not.toBe(source.id);
    expect(copiedRecording?.id).not.toBe(recording.id);
    expect(copiedLocal?.blobKey).toBe(source.blobKey);
    expect(copiedRecording?.referenceSourceId).toBe(copiedLocal?.id);
    expect(copy.primarySourceId).toBe(copiedLocal?.id);

    const sections = await listByIndex('sections', 'projectId', copy.id);
    expect(sections.map((s) => [s.name, s.sourceId, s.startSec, s.endSec])).toEqual([['Chorus', copiedLocal?.id, 10, 20]]);
    const originalSections = await listByIndex('sections', 'projectId', project.id);
    expect(sections[0]?.id).not.toBe(originalSections[0]?.id);
    expect(await listByIndex('bookmarks', 'sourceId', copiedLocal?.id ?? '')).toHaveLength(1);
    expect(await listByIndex('keyframes', 'sourceId', copiedLocal?.id ?? '')).toHaveLength(1);
    const grid = await getRecord('beatGrids', copiedLocal?.id ?? '');
    expect(grid).toMatchObject({ id: copiedLocal?.id, sourceId: copiedLocal?.id, projectId: copy.id, segments: [{ startSec: 0.25, bpm: 100 }] });

    expect(await listByIndex('sessions', 'projectId', copy.id)).toEqual([]);

    // The original is untouched.
    expect(await getRecord('projects', project.id)).toEqual(original);
    expect(await listByIndex('sources', 'projectId', project.id)).toHaveLength(2);
    expect(await listByIndex('sessions', 'projectId', project.id)).toHaveLength(1);
    expect(await getRecord('beatGrids', source.id)).toBeDefined();
  });

  it('returns undefined for unknown projects and trims an empty suffix', async () => {
    expect(await duplicateProject('missing', '(copy)')).toBeUndefined();
    const project = await createProject({ title: 'Solo' });
    expect((await duplicateProject(project.id, ''))?.title).toBe('Solo');
  });

  it('shares media bytes by key (isBlobShared)', async () => {
    const { project, source } = await projectWithLocalVideo();
    const yt = await youtubeSource(project.id);
    expect(await isBlobShared(source)).toBe(false);
    expect(await isBlobShared(yt)).toBe(false);
    const copy = await duplicateProject(project.id, '(copy)');
    expect(await isBlobShared(source)).toBe(true);
    const copied = (await listByIndex('sources', 'projectId', copy?.id ?? '')).find((s) => s.kind === 'local');
    expect(copied && (await isBlobShared(copied))).toBe(true);
    expect(await isBlobShared(yt)).toBe(false);
  });
});

describe('shared media after duplicateProject', () => {
  it('deleting the original project keeps the bytes the copy still needs', async () => {
    const { project } = await projectWithLocalVideo('shared-bytes');
    const copy = await duplicateProject(project.id, '(copy)');
    const copied = (await listByIndex('sources', 'projectId', copy?.id ?? ''))[0];
    expect(copied).toBeDefined();
    if (!copied) return;

    await deleteProject(project.id);

    expect(await blobText(copied)).toBe('shared-bytes');
    expect(await isBlobShared(copied)).toBe(false);
  });

  it('deleting the copied source keeps the original playable', async () => {
    const { project, source } = await projectWithLocalVideo('shared-bytes');
    const copy = await duplicateProject(project.id, '(copy)');
    const copied = (await listByIndex('sources', 'projectId', copy?.id ?? ''))[0];
    if (!copied) throw new Error('copy has no source');

    await deleteSource(copied.id);

    expect(await blobText(source)).toBe('shared-bytes');
  });

  it('removes the bytes once the last source that uses them is deleted', async () => {
    const { project, source } = await projectWithLocalVideo('shared-bytes');
    const copy = await duplicateProject(project.id, '(copy)');
    await deleteProject(project.id);
    expect(await loadBlob(source.storage, source.blobKey)).not.toBeNull();
    await deleteProject(copy?.id ?? '');
    expect(await loadBlob(source.storage, source.blobKey)).toBeNull();
  });
});
