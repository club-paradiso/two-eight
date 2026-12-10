import { describe, expect, it } from 'vitest';
import type { Collection, PracticeSession, Project, Section, SourceRecord } from '@/lib/types';
import {
  DEFAULT_SORT,
  EMPTY_QUERY,
  MAX_QUERY_LENGTH,
  buildEntries,
  clearFilters,
  collectTags,
  collectionSize,
  decodeLibraryQuery,
  encodeLibraryQuery,
  hasActiveFilters,
  matchesSearch,
  normalizeText,
  presentSourceKinds,
  queryLibrary,
  searchTerms,
  sortCollections,
  sortEntries,
  type LibraryEntry,
  type LibraryQuery,
} from './filter';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 9, 12);

function project(id: string, patch: Partial<Project> = {}): Project {
  return {
    id,
    title: id,
    tags: [],
    status: 'learning',
    favorite: false,
    notes: '',
    createdAt: NOW - 10 * DAY,
    updatedAt: NOW - 10 * DAY,
    ...patch,
  };
}

function source(id: string, projectId: string, kind: SourceRecord['kind']): SourceRecord {
  return { id, projectId, kind, role: 'reference', title: id, createdAt: NOW, updatedAt: NOW };
}

function section(id: string, projectId: string, completed: boolean): Section {
  return {
    id,
    projectId,
    sourceId: `s-${projectId}`,
    name: id,
    kind: 'custom',
    startSec: 0,
    endSec: 8,
    color: 'lime',
    origin: 'manual',
    completed,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function session(id: string, projectId: string, endedAt: number, activeSec: number): PracticeSession {
  return {
    id,
    projectId,
    sourceId: `s-${projectId}`,
    startedAt: endedAt - activeSec * 1000,
    endedAt,
    activeSec,
    mode: 'breakdown',
    loopsCompleted: 1,
    rateSeconds: {},
    sections: {},
    createdAt: endedAt,
    updatedAt: endedAt,
  };
}

function collection(id: string, name: string, projectIds: string[]): Collection {
  return { id, name, projectIds, createdAt: NOW, updatedAt: NOW };
}

/** A small library covering every filter dimension. */
function fixture() {
  const projects = [
    project('chorus', {
      title: 'Chorus drill',
      songTitle: 'Hype Boy',
      artist: 'NewJeans',
      tags: ['kpop', 'Chorus'],
      favorite: true,
      lastPracticedAt: NOW - 2 * DAY,
      createdAt: NOW - 20 * DAY,
    }),
    project('break', { title: '댄스 브레이크', tags: ['break'], notes: '팔 각도 주의', createdAt: NOW - 5 * DAY }),
    project('class', { title: 'Saturday class combo', status: 'new', album: 'Get Up', genre: 'hiphop', createdAt: NOW - 1 * DAY }),
    project('full', { title: 'Full run-through', status: 'completed', favorite: true, targetMember: 'Minji', createdAt: NOW - 30 * DAY }),
  ];
  const sources = [
    source('s-chorus', 'chorus', 'local'),
    source('r-chorus', 'chorus', 'recording'),
    source('s-break', 'break', 'youtube'),
    source('s-full', 'full', 'local'),
    source('y-full', 'full', 'youtube'),
  ];
  const sections = [
    section('a', 'chorus', true),
    section('b', 'chorus', false),
    section('c', 'break', false),
    section('d', 'full', true),
    section('e', 'full', true),
  ];
  const sessions = [
    session('1', 'chorus', NOW - 2 * DAY, 600),
    session('2', 'chorus', NOW - 3 * DAY, 300),
    // Practiced via a session only (the project stamp is missing): still counts as practiced.
    session('3', 'break', NOW - 1 * DAY, 120),
  ];
  const collections = [collection('showcase', 'Showcase set', ['chorus', 'full', 'deleted-project']), collection('warm', 'Warm-up', [])];
  return { projects, sources, sections, sessions, collections };
}

const ids = (entries: readonly LibraryEntry[]) => entries.map((e) => e.project.id);
const q = (patch: Partial<LibraryQuery>): LibraryQuery => ({ ...EMPTY_QUERY, ...patch });

describe('URL state', () => {
  it('decodes defaults from an empty query string', () => {
    expect(decodeLibraryQuery(new URLSearchParams(''))).toEqual(EMPTY_QUERY);
  });

  it('round-trips every field', () => {
    const query: LibraryQuery = {
      q: '브레이크 kpop',
      sort: 'progress',
      status: 'learning',
      favorites: true,
      source: 'youtube',
      tag: 'K-Pop & dance',
      collection: 'c-showcase_1',
    };
    const encoded = encodeLibraryQuery(query);
    expect(decodeLibraryQuery(new URLSearchParams(encoded))).toEqual(query);
  });

  it('omits defaults so an unfiltered library has a clean URL', () => {
    expect(encodeLibraryQuery(EMPTY_QUERY)).toBe('');
    expect(encodeLibraryQuery(q({ sort: DEFAULT_SORT, q: '   ' }))).toBe('');
    expect(encodeLibraryQuery(q({ sort: 'title' }))).toBe('sort=title');
  });

  it('ignores unknown or malformed values instead of guessing', () => {
    const decoded = decodeLibraryQuery(
      new URLSearchParams('sort=popular&status=archived&source=vimeo&fav=yes&collection=../../etc&tag=' + 'x'.repeat(200)),
    );
    expect(decoded).toEqual(EMPTY_QUERY);
  });

  it('trims and caps the search text', () => {
    const decoded = decodeLibraryQuery(new URLSearchParams({ q: `  ${'a'.repeat(500)}  ` }));
    expect(decoded.q).toHaveLength(MAX_QUERY_LENGTH);
  });

  it('reports active filters and clears them without touching the sort', () => {
    expect(hasActiveFilters(q({ sort: 'title' }))).toBe(false);
    expect(hasActiveFilters(q({ q: ' ' }))).toBe(false);
    for (const patch of [{ q: 'x' }, { status: 'new' as const }, { favorites: true }, { source: 'local' as const }, { tag: 't' }, { collection: 'c' }]) {
      expect(hasActiveFilters(q(patch))).toBe(true);
    }
    expect(clearFilters(q({ q: 'x', sort: 'title', favorites: true, collection: 'c' }))).toEqual(q({ sort: 'title' }));
  });
});

describe('buildEntries', () => {
  it('derives source kinds, practice totals, progress and collections from the records', () => {
    const entries = buildEntries(fixture());
    const chorus = entries.find((e) => e.project.id === 'chorus')!;
    expect(chorus.sourceKinds).toEqual(['local', 'recording']);
    expect(chorus.sourceCount).toBe(2);
    expect(chorus.practiceSec).toBe(900);
    expect(chorus.sessionCount).toBe(2);
    expect(chorus.lastPracticedAt).toBe(NOW - 2 * DAY);
    expect(chorus.progress).toEqual({ sectionCount: 2, completedCount: 1, ratio: 0.5 });
    expect(chorus.collectionIds).toEqual(['showcase']);

    const full = entries.find((e) => e.project.id === 'full')!;
    expect(full.sourceKinds).toEqual(['local', 'youtube']);
    expect(full.practiceSec).toBe(0);
    expect(full.lastPracticedAt).toBeUndefined();

    const brk = entries.find((e) => e.project.id === 'break')!;
    expect(brk.lastPracticedAt).toBe(NOW - 1 * DAY);

    const cls = entries.find((e) => e.project.id === 'class')!;
    expect(cls.sourceKinds).toEqual([]);
    expect(cls.progress.ratio).toBeNull();
  });

  it('lists only the source kinds that exist', () => {
    expect(presentSourceKinds(buildEntries(fixture()))).toEqual(['local', 'youtube', 'recording']);
  });
});

describe('search', () => {
  it('normalises case, width, spacing and decomposed Hangul', () => {
    expect(normalizeText('  Hype   BOY ')).toBe('hype boy');
    expect(normalizeText('ＫＰＯＰ')).toBe('kpop');
    const decomposed = '브레이크'.normalize('NFD');
    expect(decomposed).not.toBe('브레이크');
    expect(normalizeText(decomposed)).toBe('브레이크');
    expect(searchTerms('  Hype   boy ')).toEqual(['hype', 'boy']);
    expect(searchTerms('   ')).toEqual([]);
  });

  it('matches title, song, artist, album, genre, member, tags and notes', () => {
    const { projects } = fixture();
    const find = (text: string) => projects.filter((p) => matchesSearch(p, searchTerms(text))).map((p) => p.id);
    expect(find('chorus')).toEqual(['chorus']); // title + tag
    expect(find('hype boy')).toEqual(['chorus']); // song, all terms
    expect(find('newjeans')).toEqual(['chorus']); // artist, case-insensitive
    expect(find('get up')).toEqual(['class']); // album
    expect(find('HIPHOP')).toEqual(['class']); // genre
    expect(find('minji')).toEqual(['full']); // member
    expect(find('break')).toEqual(['break']); // tag
    expect(find('각도')).toEqual(['break']); // Korean notes
    expect(find('브레이크')).toEqual(['break']); // Korean title
    expect(find('브레이크'.normalize('NFD'))).toEqual(['break']);
    expect(find('chorus nothing')).toEqual([]); // every term must match
  });
});

describe('filters', () => {
  const entries = buildEntries(fixture());

  it('filters by status, favorites, source kind, tag and collection', () => {
    expect(ids(queryLibrary(entries, q({ status: 'new' }), 'en'))).toEqual(['class']);
    expect(ids(queryLibrary(entries, q({ status: 'completed' }), 'en'))).toEqual(['full']);
    expect(ids(queryLibrary(entries, q({ favorites: true, sort: 'title' }), 'en'))).toEqual(['chorus', 'full']);
    expect(ids(queryLibrary(entries, q({ source: 'youtube', sort: 'title' }), 'en'))).toEqual(['full', 'break']);
    expect(ids(queryLibrary(entries, q({ source: 'recording' }), 'en'))).toEqual(['chorus']);
    expect(ids(queryLibrary(entries, q({ tag: 'CHORUS' }), 'en'))).toEqual(['chorus']);
    expect(ids(queryLibrary(entries, q({ collection: 'showcase', sort: 'title' }), 'en'))).toEqual(['chorus', 'full']);
    expect(ids(queryLibrary(entries, q({ collection: 'warm' }), 'en'))).toEqual([]);
  });

  it('combines search and filters', () => {
    expect(ids(queryLibrary(entries, q({ q: 'run', favorites: true }), 'en'))).toEqual(['full']);
    expect(ids(queryLibrary(entries, q({ q: 'run', status: 'learning' }), 'en'))).toEqual([]);
  });
});

describe('sorting', () => {
  const entries = buildEntries(fixture());

  it('recently practiced first; never-practiced after, newest first', () => {
    expect(ids(sortEntries(entries, 'practiced', 'en'))).toEqual(['break', 'chorus', 'class', 'full']);
  });

  it('recently added', () => {
    expect(ids(sortEntries(entries, 'added', 'en'))).toEqual(['class', 'break', 'chorus', 'full']);
  });

  it('title A–Z with the language collation', () => {
    expect(ids(sortEntries(entries, 'title', 'en'))).toEqual(['chorus', 'full', 'class', 'break']);
    const numbered = buildEntries({
      ...fixture(),
      projects: [project('a', { title: 'Part 10' }), project('b', { title: 'part 2' }), project('c', { title: '가나다' })],
    });
    // Numeric-aware ("2" before "10"), case-insensitive; Korean collation puts Hangul first, English puts Latin first.
    expect(ids(sortEntries(numbered, 'title', 'en'))).toEqual(['b', 'a', 'c']);
    expect(ids(sortEntries(numbered, 'title', 'ko'))).toEqual(['c', 'b', 'a']);
  });

  it('progress: most complete first, unmeasurable (no sections) last', () => {
    expect(ids(sortEntries(entries, 'progress', 'en'))).toEqual(['full', 'chorus', 'break', 'class']);
  });

  it('does not mutate its input', () => {
    const before = ids(entries);
    sortEntries(entries, 'title', 'en');
    expect(ids(entries)).toEqual(before);
  });
});

describe('facets', () => {
  it('collects distinct tags case-insensitively with counts', () => {
    const projects = [
      project('a', { tags: ['kpop', 'Chorus'] }),
      project('b', { tags: ['KPOP', 'break', 'kpop'] }),
      project('c', { tags: ['  ', '안무'] }),
    ];
    expect(collectTags(projects, 'en')).toEqual([
      { tag: 'break', count: 1 },
      { tag: 'Chorus', count: 1 },
      { tag: 'kpop', count: 2 },
      { tag: '안무', count: 1 },
    ]);
  });

  it('sorts collections by name and counts only live projects', () => {
    const { collections } = fixture();
    expect(sortCollections(collections, 'en').map((c) => c.name)).toEqual(['Showcase set', 'Warm-up']);
    expect(collectionSize(collections[0]!, new Set(['chorus', 'full', 'break']))).toBe(2);
  });
});
