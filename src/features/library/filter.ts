import { practiceByProject, projectProgress, type ProjectProgress } from '@/engines/practice/insights';
import { locale } from '@/lib/format';
import type {
  Collection,
  Language,
  PracticeSession,
  Project,
  ProjectStatus,
  Section,
  SourceKind,
  SourceRecord,
} from '@/lib/types';

/**
 * Library search, filtering and sorting, plus the URL encoding of that state.
 * Pure functions only: the screen feeds them live IndexedDB records.
 */

/* ------------------------------------------------------------------ */
/* Query state                                                         */
/* ------------------------------------------------------------------ */

export const SORT_KEYS = ['practiced', 'added', 'title', 'progress'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export const DEFAULT_SORT: SortKey = 'practiced';

export const STATUSES: readonly ProjectStatus[] = ['new', 'learning', 'completed'];
/** Display order for source kinds. */
export const SOURCE_KINDS: readonly SourceKind[] = ['local', 'youtube', 'cloud', 'recording'];

export const MAX_QUERY_LENGTH = 200;
const MAX_TAG_PARAM_LENGTH = 64;
const ID_PATTERN = /^[\w.:-]{1,128}$/;

export interface LibraryQuery {
  /** Free-text search as typed (only trimmed at the ends when read from the URL). */
  q: string;
  sort: SortKey;
  status?: ProjectStatus;
  favorites: boolean;
  source?: SourceKind;
  tag?: string;
  collection?: string;
}

export const EMPTY_QUERY: LibraryQuery = { q: '', sort: DEFAULT_SORT, favorites: false };

/** Minimal read interface shared by `URLSearchParams` and Next's `ReadonlyURLSearchParams`. */
export interface ParamsLike {
  get(name: string): string | null;
}

const isSortKey = (value: string | null): value is SortKey => value !== null && (SORT_KEYS as readonly string[]).includes(value);
const isStatus = (value: string | null): value is ProjectStatus => value !== null && (STATUSES as readonly string[]).includes(value);
const isSourceKind = (value: string | null): value is SourceKind =>
  value !== null && (SOURCE_KINDS as readonly string[]).includes(value);

/** Reads the library state from a query string. Unknown or malformed values fall back to the defaults. */
export function decodeLibraryQuery(params: ParamsLike): LibraryQuery {
  const query: LibraryQuery = {
    q: (params.get('q') ?? '').trim().slice(0, MAX_QUERY_LENGTH),
    sort: DEFAULT_SORT,
    favorites: params.get('fav') === '1',
  };
  const sort = params.get('sort');
  if (isSortKey(sort)) query.sort = sort;
  const status = params.get('status');
  if (isStatus(status)) query.status = status;
  const source = params.get('source');
  if (isSourceKind(source)) query.source = source;
  const tag = (params.get('tag') ?? '').trim();
  if (tag && tag.length <= MAX_TAG_PARAM_LENGTH) query.tag = tag;
  const collection = params.get('collection');
  if (collection && ID_PATTERN.test(collection)) query.collection = collection;
  return query;
}

/** Serialises the state without a leading `?`. Defaults are omitted, so a fresh library has a clean URL. */
export function encodeLibraryQuery(query: LibraryQuery): string {
  const params = new URLSearchParams();
  const q = query.q.trim().slice(0, MAX_QUERY_LENGTH);
  if (q) params.set('q', q);
  if (query.sort !== DEFAULT_SORT) params.set('sort', query.sort);
  if (query.status) params.set('status', query.status);
  if (query.favorites) params.set('fav', '1');
  if (query.source) params.set('source', query.source);
  if (query.tag) params.set('tag', query.tag);
  if (query.collection) params.set('collection', query.collection);
  return params.toString();
}

/** True when anything narrows the list (sorting does not). */
export function hasActiveFilters(query: LibraryQuery): boolean {
  return Boolean(query.q.trim() || query.status || query.favorites || query.source || query.tag || query.collection);
}

/** Clears search and every filter; keeps the sort order the user picked. */
export function clearFilters(query: LibraryQuery): LibraryQuery {
  return { ...EMPTY_QUERY, sort: query.sort };
}

/* ------------------------------------------------------------------ */
/* Entries: one project plus the facts the list shows about it         */
/* ------------------------------------------------------------------ */

export interface LibraryEntry {
  project: Project;
  /** Distinct kinds of the project's videos, in `SOURCE_KINDS` order. */
  sourceKinds: SourceKind[];
  sourceCount: number;
  /** Latest of the project's own stamp and its recorded sessions. Undefined = never practiced. */
  lastPracticedAt?: number;
  /** Seconds of recorded practice (sum of session `activeSec`). */
  practiceSec: number;
  sessionCount: number;
  progress: ProjectProgress;
  collectionIds: string[];
}

export interface LibraryData {
  projects: readonly Project[];
  sources: readonly SourceRecord[];
  sections: readonly Section[];
  sessions: readonly PracticeSession[];
  collections: readonly Collection[];
}

function groupByProject<T extends { projectId: string }>(items: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const list = map.get(item.projectId);
    if (list) list.push(item);
    else map.set(item.projectId, [item]);
  }
  return map;
}

export function buildEntries(data: LibraryData): LibraryEntry[] {
  const sourcesBy = groupByProject(data.sources);
  const sectionsBy = groupByProject(data.sections);
  const practice = new Map(practiceByProject(data.sessions).map((p) => [p.projectId, p] as const));
  const collectionsBy = new Map<string, string[]>();
  for (const collection of data.collections) {
    for (const projectId of collection.projectIds) {
      const list = collectionsBy.get(projectId);
      if (list) list.push(collection.id);
      else collectionsBy.set(projectId, [collection.id]);
    }
  }

  return data.projects.map((project) => {
    const sources = sourcesBy.get(project.id) ?? [];
    const kinds = new Set(sources.map((s) => s.kind));
    const p = practice.get(project.id);
    const last = Math.max(project.lastPracticedAt ?? 0, p?.lastPracticedAt ?? 0);
    return {
      project,
      sourceKinds: SOURCE_KINDS.filter((kind) => kinds.has(kind)),
      sourceCount: sources.length,
      lastPracticedAt: last > 0 ? last : undefined,
      practiceSec: p?.totalSec ?? 0,
      sessionCount: p?.sessionCount ?? 0,
      progress: projectProgress(sectionsBy.get(project.id) ?? []),
      collectionIds: collectionsBy.get(project.id) ?? [],
    };
  });
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

/**
 * Case- and width-insensitive form for matching. NFKC also composes Hangul, so text
 * that arrived decomposed (macOS file names) still matches what the user types.
 */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Whitespace-separated terms; every term has to match somewhere. */
export function searchTerms(q: string): string[] {
  const normalized = normalizeText(q.slice(0, MAX_QUERY_LENGTH));
  return normalized ? normalized.split(' ') : [];
}

function haystack(project: Project): string {
  return normalizeText(
    [
      project.title,
      project.songTitle,
      project.artist,
      project.album,
      project.genre,
      project.targetMember,
      project.notes,
      ...project.tags,
    ]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join('\n'),
  );
}

export function matchesSearch(project: Project, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const text = haystack(project);
  return terms.every((term) => text.includes(term));
}

/* ------------------------------------------------------------------ */
/* Filters + sort                                                      */
/* ------------------------------------------------------------------ */

export function matchesFilters(entry: LibraryEntry, query: LibraryQuery): boolean {
  const { project } = entry;
  if (query.status && project.status !== query.status) return false;
  if (query.favorites && !project.favorite) return false;
  if (query.source && !entry.sourceKinds.includes(query.source)) return false;
  if (query.tag) {
    const wanted = normalizeText(query.tag);
    if (!project.tags.some((tag) => normalizeText(tag) === wanted)) return false;
  }
  if (query.collection && !entry.collectionIds.includes(query.collection)) return false;
  return true;
}

function collator(language: Language): Intl.Collator {
  return new Intl.Collator(locale(language), { numeric: true, sensitivity: 'base' });
}

export function sortEntries(entries: readonly LibraryEntry[], sort: SortKey, language: Language): LibraryEntry[] {
  const compareText = collator(language).compare;
  const byTitle = (a: LibraryEntry, b: LibraryEntry) =>
    compareText(a.project.title, b.project.title) || b.project.createdAt - a.project.createdAt;
  const byPracticed = (a: LibraryEntry, b: LibraryEntry) => {
    // Never-practiced projects go after practiced ones, newest first among themselves.
    if (a.lastPracticedAt !== undefined && b.lastPracticedAt !== undefined) return b.lastPracticedAt - a.lastPracticedAt;
    if (a.lastPracticedAt !== undefined) return -1;
    if (b.lastPracticedAt !== undefined) return 1;
    return b.project.createdAt - a.project.createdAt;
  };

  const out = [...entries];
  switch (sort) {
    case 'practiced':
      out.sort((a, b) => byPracticed(a, b) || byTitle(a, b));
      break;
    case 'added':
      out.sort((a, b) => b.project.createdAt - a.project.createdAt || byTitle(a, b));
      break;
    case 'title':
      out.sort(byTitle);
      break;
    case 'progress':
      out.sort((a, b) => {
        const ra = a.progress.ratio;
        const rb = b.progress.ratio;
        // Projects without sections cannot be measured; they go last instead of counting as 0 %.
        if (ra === null && rb !== null) return 1;
        if (rb === null && ra !== null) return -1;
        return (rb ?? 0) - (ra ?? 0) || b.progress.completedCount - a.progress.completedCount || byPracticed(a, b) || byTitle(a, b);
      });
      break;
  }
  return out;
}

export function queryLibrary(entries: readonly LibraryEntry[], query: LibraryQuery, language: Language): LibraryEntry[] {
  const terms = searchTerms(query.q);
  const matching = entries.filter((entry) => matchesFilters(entry, query) && matchesSearch(entry.project, terms));
  return sortEntries(matching, query.sort, language);
}

/* ------------------------------------------------------------------ */
/* Facets                                                              */
/* ------------------------------------------------------------------ */

export interface TagCount {
  tag: string;
  count: number;
}

/** Distinct tags (case-insensitive; the first spelling seen wins), alphabetical. */
export function collectTags(projects: readonly Project[], language: Language): TagCount[] {
  const map = new Map<string, TagCount>();
  for (const project of projects) {
    const seen = new Set<string>();
    for (const tag of project.tags) {
      const key = normalizeText(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const entry = map.get(key);
      if (entry) entry.count += 1;
      else map.set(key, { tag: tag.trim(), count: 1 });
    }
  }
  const compareText = collator(language).compare;
  return Array.from(map.values()).sort((a, b) => compareText(a.tag, b.tag));
}

/** Source kinds that exist in the library, in display order. */
export function presentSourceKinds(entries: readonly LibraryEntry[]): SourceKind[] {
  const kinds = new Set(entries.flatMap((entry) => entry.sourceKinds));
  return SOURCE_KINDS.filter((kind) => kinds.has(kind));
}

export function sortCollections(collections: readonly Collection[], language: Language): Collection[] {
  const compareText = collator(language).compare;
  return [...collections].sort((a, b) => compareText(a.name, b.name) || a.createdAt - b.createdAt);
}

/** Live members of a collection (ids of deleted projects are ignored). */
export function collectionSize(collection: Collection, projectIds: ReadonlySet<string>): number {
  return collection.projectIds.filter((id) => projectIds.has(id)).length;
}
