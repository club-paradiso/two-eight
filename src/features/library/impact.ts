import type { PracticeSession, Project, SourceRecord } from '@/lib/types';

/**
 * What `deleteProject` (engines/storage/library.ts) actually removes, measured from the
 * records, so the confirmation can say it precisely:
 * - every source of the project, with its sections, beat grid, bookmarks, key frames and analyses;
 * - the video bytes stored in OPFS / IndexedDB for those sources (`removeBlob`), including recordings;
 *   files linked through a File System Access handle stay on disk, only the link goes;
 * - the project's practice sessions (soft-deleted, so they leave the totals);
 * - its membership in collections.
 *
 * `removeBlob` runs even when a duplicated project still points at the same bytes,
 * so `sharedWith` names the projects that will lose their video too.
 */
export interface DeletionImpact {
  /** Distinct stored files (OPFS or IndexedDB). */
  storedFiles: number;
  /** Sum of the stored files' sizes; null when any size is unknown. */
  storedBytes: number | null;
  /** How many of the stored files are the user's own recordings. */
  storedRecordings: number;
  /** Sources that point at a file on disk through a handle. */
  linkedFiles: number;
  sessionCount: number;
  practiceSec: number;
  /** Titles of other projects whose sources use the same stored bytes. */
  sharedWith: string[];
}

const isStored = (source: SourceRecord): source is SourceRecord & { blobKey: string } =>
  (source.storage === 'opfs' || source.storage === 'idb') && typeof source.blobKey === 'string' && source.blobKey.length > 0;

export function deletionImpact(
  projectId: string,
  data: { projects: readonly Project[]; sources: readonly SourceRecord[]; sessions: readonly PracticeSession[] },
): DeletionImpact {
  const own = data.sources.filter((source) => source.projectId === projectId);
  const stored = new Map<string, SourceRecord>();
  for (const source of own) if (isStored(source) && !stored.has(source.blobKey)) stored.set(source.blobKey, source);

  let storedBytes: number | null = 0;
  let storedRecordings = 0;
  for (const source of stored.values()) {
    if (source.kind === 'recording') storedRecordings += 1;
    if (storedBytes !== null) storedBytes = typeof source.sizeBytes === 'number' ? storedBytes + source.sizeBytes : null;
  }

  const sharedProjectIds = new Set(
    data.sources
      .filter((source) => source.projectId !== projectId && isStored(source) && stored.has(source.blobKey))
      .map((source) => source.projectId),
  );
  const sharedWith = data.projects.filter((project) => sharedProjectIds.has(project.id)).map((project) => project.title);

  const sessions = data.sessions.filter((session) => session.projectId === projectId);
  return {
    storedFiles: stored.size,
    storedBytes: stored.size > 0 ? storedBytes : 0,
    storedRecordings,
    linkedFiles: own.filter((source) => source.storage === 'handle').length,
    sessionCount: sessions.length,
    practiceSec: sessions.reduce((sum, session) => sum + session.activeSec, 0),
    sharedWith,
  };
}
