import type { Bookmark, KeyFrame, Project, Section, SourceRecord } from '@/lib/types';

/** Valid records (they pass `validateRecord`), with the clock chosen by the test. */

export const ALICE = { id: '00000000-0000-4000-8000-0000000000a1', email: 'alice@example.test' };
export const BOB = { id: '00000000-0000-4000-8000-0000000000b0', email: 'bob@example.test' };

export const SMALL_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD';
/** A data URL above MAX_SYNCED_THUMBNAIL_BYTES: allowed locally, never uploaded. */
export const BIG_JPEG = `data:image/jpeg;base64,${'A'.repeat(60_000)}`;

export function project(id: string, updatedAt: number, extra: Partial<Project> = {}): Project {
  return {
    id,
    createdAt: 1,
    updatedAt,
    title: `Project ${id}`,
    tags: [],
    status: 'learning',
    favorite: false,
    notes: '',
    ...extra,
  };
}

export function source(id: string, projectId: string, updatedAt: number, extra: Partial<SourceRecord> = {}): SourceRecord {
  return {
    id,
    createdAt: 1,
    updatedAt,
    projectId,
    kind: 'local',
    role: 'reference',
    title: `Source ${id}`,
    fileName: `${id}.mp4`,
    mime: 'video/mp4',
    sizeBytes: 1234,
    blobKey: `blob-${id}`,
    storage: 'opfs',
    durationSec: 30,
    ...extra,
  };
}

export function section(id: string, projectId: string, sourceId: string, updatedAt: number, extra: Partial<Section> = {}): Section {
  return {
    id,
    createdAt: 1,
    updatedAt,
    projectId,
    sourceId,
    name: `Section ${id}`,
    kind: 'verse',
    startSec: 0,
    endSec: 8,
    color: 'lime',
    origin: 'manual',
    ...extra,
  };
}

export function bookmark(id: string, projectId: string, sourceId: string, updatedAt: number, extra: Partial<Bookmark> = {}): Bookmark {
  return { id, createdAt: 1, updatedAt, projectId, sourceId, timeSec: 4, label: `Mark ${id}`, ...extra };
}

export function keyframe(id: string, projectId: string, sourceId: string, updatedAt: number, extra: Partial<KeyFrame> = {}): KeyFrame {
  return { id, createdAt: 1, updatedAt, projectId, sourceId, timeSec: 2, origin: 'manual', thumb: SMALL_JPEG, ...extra };
}
