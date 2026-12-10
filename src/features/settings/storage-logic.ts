import type { Project, SourceRecord } from '@/lib/types';

/**
 * Builds the "videos stored on this device" list from source records plus what the
 * blob stores actually hold, so sizes are what is on disk, not what was imported once.
 */

export interface BlobEntry {
  location: 'opfs' | 'idb';
  sizeBytes: number;
}

export interface StoredVideo {
  sourceId: string;
  title: string;
  kind: SourceRecord['kind'];
  projectId: string;
  /** null when the owning project is gone. */
  projectTitle: string | null;
  location: 'opfs' | 'idb';
  blobKey: string | null;
  /** Bytes found in storage; null when the file is missing or the size is not known. */
  sizeBytes: number | null;
  /** The record says the bytes are here, but the blob store does not have them. */
  missing: boolean;
  /** Path of the copy in the user's cloud storage (`<user id>/<blob key>`), or null when there is none. */
  cloudPath: string | null;
  /** Other live sources that point at the same stored bytes (left behind by "Duplicate project"). */
  sharedWith: Array<{ sourceId: string; projectId: string; projectTitle: string | null }>;
}

/**
 * @param inventory what the blob stores hold, by key. Pass null when listing failed:
 *   sizes then fall back to the recorded `sizeBytes` and nothing is reported missing.
 */
export function buildStoredVideos(
  sources: readonly SourceRecord[],
  projects: readonly Project[],
  inventory: ReadonlyMap<string, BlobEntry> | null,
): StoredVideo[] {
  const live = sources.filter((s) => !s.deletedAt);
  const projectTitle = new Map(projects.filter((p) => !p.deletedAt).map((p) => [p.id, p.title] as const));
  const byKey = new Map<string, SourceRecord[]>();
  for (const source of live) {
    if (!source.blobKey) continue;
    const list = byKey.get(source.blobKey) ?? [];
    list.push(source);
    byKey.set(source.blobKey, list);
  }

  const out: StoredVideo[] = [];
  for (const source of live) {
    if (source.storage !== 'opfs' && source.storage !== 'idb') continue;
    const key = source.blobKey ?? null;
    let sizeBytes: number | null;
    let missing: boolean;
    if (inventory) {
      const entry = key ? inventory.get(key) : undefined;
      sizeBytes = entry ? entry.sizeBytes : null;
      missing = !entry;
    } else {
      sizeBytes = typeof source.sizeBytes === 'number' && Number.isFinite(source.sizeBytes) ? source.sizeBytes : null;
      missing = false;
    }
    const sharedWith = (key ? (byKey.get(key) ?? []) : [])
      .filter((other) => other.id !== source.id)
      .map((other) => ({ sourceId: other.id, projectId: other.projectId, projectTitle: projectTitle.get(other.projectId) ?? null }));
    out.push({
      sourceId: source.id,
      title: source.title,
      kind: source.kind,
      projectId: source.projectId,
      projectTitle: projectTitle.get(source.projectId) ?? null,
      location: source.storage,
      blobKey: key,
      sizeBytes,
      missing,
      cloudPath: source.cloudPath ?? null,
      sharedWith,
    });
  }
  return out.sort((a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1) || a.title.localeCompare(b.title));
}

/** Bytes held by the listed videos, counting shared files once. */
export function totalStoredBytes(videos: readonly StoredVideo[]): number {
  const seen = new Set<string>();
  let total = 0;
  for (const video of videos) {
    if (video.sizeBytes === null) continue;
    const key = video.blobKey ?? `source:${video.sourceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    total += video.sizeBytes;
  }
  return total;
}

/** What `deleteSource` takes with it, counted before asking for confirmation. */
export interface CascadeCounts {
  sections: number;
  bookmarks: number;
  keyframes: number;
  beatGrid: boolean;
}

export interface CascadeLabels {
  sections: (n: number) => string;
  bookmarks: (n: number) => string;
  keyframes: (n: number) => string;
  beatGrid: string;
}

/** The non-empty parts of a cascade, in reading order, for a sentence like "3 sections, the counts and 2 bookmarks". */
export function cascadeParts(counts: CascadeCounts, labels: CascadeLabels): string[] {
  const parts: string[] = [];
  if (counts.sections > 0) parts.push(labels.sections(counts.sections));
  if (counts.beatGrid) parts.push(labels.beatGrid);
  if (counts.bookmarks > 0) parts.push(labels.bookmarks(counts.bookmarks));
  if (counts.keyframes > 0) parts.push(labels.keyframes(counts.keyframes));
  return parts;
}
