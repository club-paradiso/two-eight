import {
  DEFAULT_VIEW,
  type BeatGrid,
  type Bookmark,
  type Collection,
  type KeyFrame,
  type PracticeSession,
  type Project,
  type Section,
  type SectionColor,
  type SectionKind,
  type SourceRecord,
  type ViewState,
} from '@/lib/types';
import { newId, now } from '@/lib/util';
import { removeBlob } from './blob-store';
import { flushCloudMediaRemovals, queueCloudCopyOfDeletedSource } from './cloud-media';
import {
  deleteAnalysesForSource,
  getRecord,
  hardDelete,
  listByIndex,
  listRecords,
  patchRecord,
  putRecord,
  putRecords,
  softDelete,
} from './db';

/**
 * Library operations: the only place that knows how records relate to each other
 * (a project owns sources; a source owns sections, a beat grid, bookmarks, key frames
 * and analyses). UI code never cascades by hand.
 */

export interface NewProjectInput {
  title: string;
  songTitle?: string;
  artist?: string;
  demo?: boolean;
}

export async function createProject(input: NewProjectInput): Promise<Project> {
  const stamp = now();
  const project: Project = {
    id: newId(),
    title: input.title.trim() || 'Untitled',
    songTitle: input.songTitle?.trim() || undefined,
    artist: input.artist?.trim() || undefined,
    tags: [],
    status: 'new',
    favorite: false,
    notes: '',
    demo: input.demo || undefined,
    createdAt: stamp,
    updatedAt: stamp,
  };
  return putRecord('projects', project, { preserveTimestamps: true });
}

export function updateProject(id: string, patch: Partial<Project>): Promise<Project | undefined> {
  return patchRecord('projects', id, patch);
}

export type NewSourceInput = Omit<SourceRecord, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'> & { id?: string };

export async function addSource(input: NewSourceInput): Promise<SourceRecord> {
  const stamp = now();
  const source: SourceRecord = {
    ...input,
    id: input.id ?? newId(),
    createdAt: stamp,
    updatedAt: stamp,
  };
  await putRecord('sources', source, { preserveTimestamps: true });
  const project = await getRecord('projects', source.projectId);
  if (project && !project.primarySourceId && source.kind !== 'recording') {
    await patchRecord('projects', project.id, {
      primarySourceId: source.id,
      thumbnail: project.thumbnail ?? source.thumbnailUrl,
    });
  }
  return source;
}

export function updateSource(id: string, patch: Partial<SourceRecord>): Promise<SourceRecord | undefined> {
  return patchRecord('sources', id, patch);
}

export function setSourceView(id: string, view: Partial<ViewState>): Promise<SourceRecord | undefined> {
  return getRecord('sources', id).then((source) => {
    if (!source) return undefined;
    return patchRecord('sources', id, { view: { ...DEFAULT_VIEW, ...source.view, ...view } });
  });
}

/**
 * Stores the complete view of a source in one transaction (no read first), so a save started while
 * the page is being hidden or closed has the best chance to finish.
 */
export function saveSourceView(id: string, view: ViewState): Promise<SourceRecord | undefined> {
  return patchRecord('sources', id, { view: { ...DEFAULT_VIEW, ...view } });
}

/**
 * Removes a source, everything annotated on it, and its media bytes — on this device and,
 * when it has a cloud copy that no other live source uses, in the cloud (queued, so it also
 * happens when the deletion is made offline or signed out; see cloud-media.ts).
 */
export async function deleteSource(sourceId: string): Promise<void> {
  const source = await getRecord('sources', sourceId);
  if (!source) return;
  // After `duplicateProject` several sources point at the same bytes: decide before anything is
  // tombstoned whether another live source still needs them.
  const blobShared = await isBlobShared(source);
  const cloudQueued = await queueCloudCopyOfDeletedSource(source);
  const [sections, bookmarks, keyframes] = await Promise.all([
    listByIndex('sections', 'sourceId', sourceId),
    listByIndex('bookmarks', 'sourceId', sourceId),
    listByIndex('keyframes', 'sourceId', sourceId),
  ]);
  await softDelete('sections', sections.map((s) => s.id));
  await softDelete('bookmarks', bookmarks.map((b) => b.id));
  await softDelete('keyframes', keyframes.map((k) => k.id));
  await softDelete('beatGrids', [sourceId]);
  await deleteAnalysesForSource(sourceId);
  if (!blobShared) await removeBlob(source.storage, source.blobKey);
  if (source.storage === 'handle') await hardDelete('meta', [handleMetaKey(sourceId)]);
  await softDelete('sources', [sourceId]);

  const project = await getRecord('projects', source.projectId);
  if (project?.primarySourceId === sourceId) {
    const remaining = (await listByIndex('sources', 'projectId', project.id)).filter((s) => s.kind !== 'recording');
    await patchRecord('projects', project.id, { primarySourceId: remaining[0]?.id });
  }
  // Not awaited: the network must not hold up a local deletion. Failures stay queued.
  if (cloudQueued) void flushCloudMediaRemovals();
}

export async function deleteProject(projectId: string): Promise<void> {
  const sources = await listByIndex('sources', 'projectId', projectId);
  for (const source of sources) await deleteSource(source.id);
  const sessions = await listByIndex('sessions', 'projectId', projectId);
  await softDelete('sessions', sessions.map((s) => s.id));
  const collections = await listRecords('collections');
  for (const collection of collections) {
    if (collection.projectIds.includes(projectId)) {
      await patchRecord('collections', collection.id, {
        projectIds: collection.projectIds.filter((id) => id !== projectId),
      });
    }
  }
  await softDelete('projects', [projectId]);
}

/**
 * Duplicates a project's metadata and annotations. Media bytes are shared by key,
 * not copied (they are immutable); the copy points at the same stored blobs.
 * Practice history is intentionally not copied — it did not happen on the copy.
 */
export async function duplicateProject(projectId: string, titleSuffix: string): Promise<Project | undefined> {
  const project = await getRecord('projects', projectId);
  if (!project) return undefined;
  const stamp = now();
  const sources = await listByIndex('sources', 'projectId', projectId);
  const idMap = new Map<string, string>();
  for (const source of sources) idMap.set(source.id, newId());

  const copy: Project = {
    ...project,
    id: newId(),
    title: `${project.title} ${titleSuffix}`.trim(),
    primarySourceId: project.primarySourceId ? idMap.get(project.primarySourceId) : undefined,
    lastPracticedAt: undefined,
    status: 'new',
    demo: undefined,
    createdAt: stamp,
    updatedAt: stamp,
  };
  await putRecord('projects', copy, { preserveTimestamps: true });

  const remap = (id: string) => idMap.get(id) ?? id;
  await putRecords(
    'sources',
    sources.map((source) => ({
      ...source,
      id: remap(source.id),
      projectId: copy.id,
      referenceSourceId: source.referenceSourceId ? remap(source.referenceSourceId) : undefined,
      createdAt: stamp,
      updatedAt: stamp,
    })),
    { preserveTimestamps: true },
  );

  const [sections, bookmarks, keyframes, grids] = await Promise.all([
    listByIndex('sections', 'projectId', projectId),
    listByIndex('bookmarks', 'projectId', projectId),
    listByIndex('keyframes', 'projectId', projectId),
    listByIndex('beatGrids', 'projectId', projectId),
  ]);
  await putRecords(
    'sections',
    sections.map((s) => ({ ...s, id: newId(), projectId: copy.id, sourceId: remap(s.sourceId), createdAt: stamp, updatedAt: stamp })),
    { preserveTimestamps: true },
  );
  await putRecords(
    'bookmarks',
    bookmarks.map((b) => ({ ...b, id: newId(), projectId: copy.id, sourceId: remap(b.sourceId), createdAt: stamp, updatedAt: stamp })),
    { preserveTimestamps: true },
  );
  await putRecords(
    'keyframes',
    keyframes.map((k) => ({ ...k, id: newId(), projectId: copy.id, sourceId: remap(k.sourceId), createdAt: stamp, updatedAt: stamp })),
    { preserveTimestamps: true },
  );
  await putRecords(
    'beatGrids',
    grids.map((g) => ({ ...g, id: remap(g.sourceId), projectId: copy.id, sourceId: remap(g.sourceId), createdAt: stamp, updatedAt: stamp })),
    { preserveTimestamps: true },
  );
  return copy;
}

/** True when another live source still points at the same stored bytes (after a duplicate). */
export async function isBlobShared(source: SourceRecord): Promise<boolean> {
  if (!source.blobKey) return false;
  const all = await listRecords('sources');
  return all.some((other) => other.id !== source.id && other.blobKey === source.blobKey);
}

/* ------------------------------------------------------------------ */
/* Sections / bookmarks / key frames / grids                           */
/* ------------------------------------------------------------------ */

const COLOR_CYCLE: SectionColor[] = ['lime', 'sky', 'coral', 'lilac', 'amber', 'mint', 'rose', 'sand'];

export function nextSectionColor(existing: readonly Section[]): SectionColor {
  return COLOR_CYCLE[existing.length % COLOR_CYCLE.length] ?? 'lime';
}

export interface NewSectionInput {
  projectId: string;
  sourceId: string;
  name: string;
  kind?: SectionKind;
  startSec: number;
  endSec: number;
  color?: SectionColor;
  origin?: Section['origin'];
}

export async function addSection(input: NewSectionInput, existing: readonly Section[] = []): Promise<Section> {
  const stamp = now();
  const start = Math.max(0, Math.min(input.startSec, input.endSec));
  const end = Math.max(start, input.startSec, input.endSec);
  const section: Section = {
    id: newId(),
    projectId: input.projectId,
    sourceId: input.sourceId,
    name: input.name,
    kind: input.kind ?? 'custom',
    startSec: start,
    endSec: end,
    color: input.color ?? nextSectionColor(existing),
    origin: input.origin ?? 'manual',
    createdAt: stamp,
    updatedAt: stamp,
  };
  return putRecord('sections', section, { preserveTimestamps: true });
}

export function updateSection(id: string, patch: Partial<Section>): Promise<Section | undefined> {
  return patchRecord('sections', id, patch);
}

export function deleteSections(ids: readonly string[]): Promise<void> {
  return softDelete('sections', ids);
}

export async function addBookmark(input: Pick<Bookmark, 'projectId' | 'sourceId' | 'timeSec' | 'label'>): Promise<Bookmark> {
  const stamp = now();
  return putRecord('bookmarks', { ...input, id: newId(), createdAt: stamp, updatedAt: stamp }, { preserveTimestamps: true });
}

export function deleteBookmarks(ids: readonly string[]): Promise<void> {
  return softDelete('bookmarks', ids);
}

export async function addKeyFrame(
  input: Pick<KeyFrame, 'projectId' | 'sourceId' | 'timeSec' | 'origin'> & { label?: string; thumb?: string },
): Promise<KeyFrame> {
  const stamp = now();
  return putRecord('keyframes', { ...input, id: newId(), createdAt: stamp, updatedAt: stamp }, { preserveTimestamps: true });
}

export function deleteKeyFrames(ids: readonly string[]): Promise<void> {
  return softDelete('keyframes', ids);
}

export async function saveBeatGrid(
  grid: Omit<BeatGrid, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'>,
): Promise<BeatGrid> {
  const existing = await getRecord('beatGrids', grid.sourceId);
  const stamp = now();
  return putRecord(
    'beatGrids',
    { ...grid, id: grid.sourceId, createdAt: existing?.createdAt ?? stamp, updatedAt: stamp },
    { preserveTimestamps: true },
  );
}

export function deleteBeatGrid(sourceId: string): Promise<void> {
  return softDelete('beatGrids', [sourceId]);
}

/* ------------------------------------------------------------------ */
/* Practice sessions                                                   */
/* ------------------------------------------------------------------ */

/** Sessions shorter than this are noise (opened and closed) and are not recorded. */
export const MIN_SESSION_ACTIVE_SEC = 5;

export async function saveSession(session: PracticeSession): Promise<PracticeSession | undefined> {
  if (session.activeSec < MIN_SESSION_ACTIVE_SEC && session.loopsCompleted === 0) return undefined;
  const saved = await putRecord('sessions', session);
  const project = await getRecord('projects', session.projectId);
  if (project) {
    await patchRecord('projects', project.id, {
      lastPracticedAt: Math.max(project.lastPracticedAt ?? 0, session.endedAt),
      status: project.status === 'new' ? 'learning' : project.status,
    });
  }
  return saved;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

export async function createCollection(name: string): Promise<Collection> {
  const stamp = now();
  return putRecord(
    'collections',
    { id: newId(), name: name.trim() || 'Untitled', projectIds: [], createdAt: stamp, updatedAt: stamp },
    { preserveTimestamps: true },
  );
}

export async function toggleInCollection(collectionId: string, projectId: string): Promise<void> {
  const collection = await getRecord('collections', collectionId);
  if (!collection) return;
  const has = collection.projectIds.includes(projectId);
  await patchRecord('collections', collectionId, {
    projectIds: has ? collection.projectIds.filter((id) => id !== projectId) : [...collection.projectIds, projectId],
  });
}

export function deleteCollection(id: string): Promise<void> {
  return softDelete('collections', [id]);
}

export function handleMetaKey(sourceId: string): string {
  return `handle:${sourceId}`;
}
