import { describe, expect, it } from 'vitest';
import type { Project, SourceRecord } from '@/lib/types';
import { buildStoredVideos, cascadeParts, totalStoredBytes, type BlobEntry } from './storage-logic';

const T = 1_760_000_000_000;

const project = (id: string, title: string, extra: Partial<Project> = {}): Project => ({
  id,
  title,
  createdAt: T,
  updatedAt: T,
  tags: [],
  status: 'new',
  favorite: false,
  notes: '',
  ...extra,
});

const source = (id: string, projectId: string, extra: Partial<SourceRecord> = {}): SourceRecord => ({
  id,
  projectId,
  title: id,
  kind: 'local',
  role: 'reference',
  createdAt: T,
  updatedAt: T,
  storage: 'opfs',
  blobKey: `blob-${id}`,
  sizeBytes: 1000,
  ...extra,
});

describe('buildStoredVideos', () => {
  const projects = [project('p1', 'Chorus'), project('p2', 'Copy of chorus'), project('gone', 'Deleted', { deletedAt: T })];

  it('lists only stored media (opfs / idb), with project titles and real sizes', () => {
    const sources = [
      source('a', 'p1', { storage: 'opfs' }),
      source('b', 'p1', { storage: 'idb', kind: 'recording' }),
      source('yt', 'p1', { kind: 'youtube', storage: 'none', blobKey: undefined }),
      source('h', 'p1', { storage: 'handle' }),
      source('relink', 'p1', { storage: 'none' }),
      source('dead', 'p1', { deletedAt: T }),
    ];
    const inventory = new Map<string, BlobEntry>([
      ['blob-a', { location: 'opfs', sizeBytes: 5_000 }],
      ['blob-b', { location: 'idb', sizeBytes: 9_000 }],
    ]);
    const list = buildStoredVideos(sources, projects, inventory);
    expect(list.map((v) => v.sourceId)).toEqual(['b', 'a']);
    expect(list[0]).toMatchObject({ projectTitle: 'Chorus', location: 'idb', sizeBytes: 9_000, missing: false, kind: 'recording' });
    expect(list[1]).toMatchObject({ sizeBytes: 5_000, missing: false });
  });

  it('marks files the record claims but storage does not have', () => {
    const list = buildStoredVideos([source('a', 'p1'), source('nokey', 'p1', { blobKey: undefined })], projects, new Map());
    expect(list.every((v) => v.missing && v.sizeBytes === null)).toBe(true);
  });

  it('falls back to recorded sizes when storage could not be listed', () => {
    const list = buildStoredVideos([source('a', 'p1', { sizeBytes: 1234 }), source('b', 'p1', { sizeBytes: undefined })], projects, null);
    expect(list.find((v) => v.sourceId === 'a')).toMatchObject({ sizeBytes: 1234, missing: false });
    expect(list.find((v) => v.sourceId === 'b')).toMatchObject({ sizeBytes: null, missing: false });
  });

  it('reports other sources sharing the same bytes (duplicated projects)', () => {
    const sources = [source('a', 'p1', { blobKey: 'shared' }), source('a2', 'p2', { blobKey: 'shared' }), source('c', 'p1')];
    const inventory = new Map<string, BlobEntry>([
      ['shared', { location: 'opfs', sizeBytes: 7_000 }],
      ['blob-c', { location: 'opfs', sizeBytes: 100 }],
    ]);
    const list = buildStoredVideos(sources, projects, inventory);
    const a = list.find((v) => v.sourceId === 'a')!;
    expect(a.sharedWith).toEqual([{ sourceId: 'a2', projectId: 'p2', projectTitle: 'Copy of chorus' }]);
    expect(list.find((v) => v.sourceId === 'c')!.sharedWith).toEqual([]);
    // The shared file is counted once.
    expect(totalStoredBytes(list)).toBe(7_100);
  });

  it('carries the cloud copy path when there is one', () => {
    const sources = [source('a', 'p1', { cloudPath: 'u/blob-a' }), source('b', 'p1')];
    const videos = buildStoredVideos(sources, projects, null);
    expect(videos.find((v) => v.sourceId === 'a')?.cloudPath).toBe('u/blob-a');
    expect(videos.find((v) => v.sourceId === 'b')?.cloudPath).toBeNull();
  });

  it('gives a null project title when the project is gone', () => {
    const list = buildStoredVideos([source('a', 'gone')], projects, null);
    expect(list[0]!.projectTitle).toBeNull();
  });
});

describe('totalStoredBytes', () => {
  it('ignores unknown sizes', () => {
    const list = buildStoredVideos([source('a', 'p1', { sizeBytes: 10 }), source('b', 'p1', { sizeBytes: undefined })], [], null);
    expect(totalStoredBytes(list)).toBe(10);
  });
});

describe('cascadeParts', () => {
  const labels = {
    sections: (n: number) => `${n} sections`,
    bookmarks: (n: number) => `${n} bookmarks`,
    keyframes: (n: number) => `${n} key frames`,
    beatGrid: 'the counts',
  };

  it('lists only what exists, in reading order', () => {
    expect(cascadeParts({ sections: 3, bookmarks: 2, keyframes: 0, beatGrid: true }, labels)).toEqual(['3 sections', 'the counts', '2 bookmarks']);
    expect(cascadeParts({ sections: 0, bookmarks: 0, keyframes: 1, beatGrid: false }, labels)).toEqual(['1 key frames']);
    expect(cascadeParts({ sections: 0, bookmarks: 0, keyframes: 0, beatGrid: false }, labels)).toEqual([]);
  });
});
