import { describe, expect, it } from 'vitest';
import type { PracticeSession, Project, SourceRecord } from '@/lib/types';
import { deletionImpact } from './impact';

const project = (id: string, title: string): Project => ({
  id,
  title,
  tags: [],
  status: 'learning',
  favorite: false,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
});

const source = (id: string, projectId: string, patch: Partial<SourceRecord>): SourceRecord => ({
  id,
  projectId,
  kind: 'local',
  role: 'reference',
  title: id,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

const session = (id: string, projectId: string, activeSec: number): PracticeSession => ({
  id,
  projectId,
  sourceId: 's',
  startedAt: 1,
  endedAt: 2,
  activeSec,
  mode: 'watch',
  loopsCompleted: 0,
  rateSeconds: {},
  sections: {},
  createdAt: 1,
  updatedAt: 1,
});

describe('deletionImpact', () => {
  it('counts stored files, recordings, linked files and practice history of the project only', () => {
    const impact = deletionImpact('a', {
      projects: [project('a', 'A'), project('b', 'B')],
      sources: [
        source('s1', 'a', { storage: 'opfs', blobKey: 'k1', sizeBytes: 1000 }),
        source('s2', 'a', { kind: 'recording', storage: 'idb', blobKey: 'k2', sizeBytes: 500 }),
        source('s3', 'a', { kind: 'youtube', storage: 'none', youtubeId: 'dQw4w9WgXcQ' }),
        source('s4', 'a', { storage: 'handle', blobKey: 'k4' }),
        source('s5', 'b', { storage: 'opfs', blobKey: 'k5', sizeBytes: 9999 }),
      ],
      sessions: [session('x', 'a', 60), session('y', 'a', 30), session('z', 'b', 1000)],
    });
    expect(impact).toEqual({
      storedFiles: 2,
      storedBytes: 1500,
      storedRecordings: 1,
      linkedFiles: 1,
      sessionCount: 2,
      practiceSec: 90,
      sharedWith: [],
    });
  });

  it('reports an unknown total size instead of an invented one', () => {
    const impact = deletionImpact('a', {
      projects: [project('a', 'A')],
      sources: [source('s1', 'a', { storage: 'opfs', blobKey: 'k1', sizeBytes: 10 }), source('s2', 'a', { storage: 'opfs', blobKey: 'k2' })],
      sessions: [],
    });
    expect(impact.storedFiles).toBe(2);
    expect(impact.storedBytes).toBeNull();
  });

  it('names other projects that share the stored bytes (duplicates)', () => {
    const impact = deletionImpact('a', {
      projects: [project('a', 'Chorus'), project('b', 'Chorus (copy)'), project('c', 'Other')],
      sources: [
        source('s1', 'a', { storage: 'opfs', blobKey: 'k1', sizeBytes: 10 }),
        source('s2', 'b', { storage: 'opfs', blobKey: 'k1', sizeBytes: 10 }),
        source('s3', 'c', { storage: 'opfs', blobKey: 'k3', sizeBytes: 10 }),
      ],
      sessions: [],
    });
    expect(impact.sharedWith).toEqual(['Chorus (copy)']);
    expect(impact.storedFiles).toBe(1);
  });

  it('is empty for a YouTube-only project without history', () => {
    const impact = deletionImpact('a', {
      projects: [project('a', 'A')],
      sources: [source('s1', 'a', { kind: 'youtube', storage: 'none', youtubeId: 'dQw4w9WgXcQ' })],
      sessions: [],
    });
    expect(impact).toMatchObject({ storedFiles: 0, storedBytes: 0, linkedFiles: 0, sessionCount: 0, sharedWith: [] });
  });
});
