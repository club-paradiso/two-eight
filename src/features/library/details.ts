import type { Collection, Project, ProjectStatus } from '@/lib/types';
import { normalizeText } from './filter';

/**
 * The "Edit details" form: parsing, validation and the patch it produces.
 * Limits sit well inside what backup validation accepts (see engines/storage/validate.ts).
 */

export const LIMITS = {
  title: 120,
  field: 120,
  tag: 32,
  tags: 20,
  notes: 5000,
  collectionName: 60,
} as const;

export type Difficulty = 0 | 1 | 2 | 3 | 4 | 5;

export interface DetailsForm {
  title: string;
  songTitle: string;
  artist: string;
  album: string;
  genre: string;
  targetMember: string;
  /** 0 = not rated. */
  difficulty: Difficulty;
  tags: string[];
  status: ProjectStatus;
  notes: string;
}

export const TEXT_FIELDS = ['songTitle', 'artist', 'album', 'genre', 'targetMember'] as const;

export function formFromProject(project: Project): DetailsForm {
  return {
    title: project.title,
    songTitle: project.songTitle ?? '',
    artist: project.artist ?? '',
    album: project.album ?? '',
    genre: project.genre ?? '',
    targetMember: project.targetMember ?? '',
    difficulty: project.difficulty ?? 0,
    tags: [...project.tags],
    status: project.status,
    notes: project.notes,
  };
}

export type DetailsError = 'required' | 'tooLong' | 'tagTooLong' | 'tooManyTags';
export type DetailsErrors = Partial<Record<keyof DetailsForm, DetailsError>>;

export function validateDetails(form: DetailsForm): DetailsErrors {
  const errors: DetailsErrors = {};
  const title = form.title.trim();
  if (!title) errors.title = 'required';
  else if (title.length > LIMITS.title) errors.title = 'tooLong';
  for (const key of TEXT_FIELDS) {
    if (form[key].trim().length > LIMITS.field) errors[key] = 'tooLong';
  }
  if (form.tags.length > LIMITS.tags) errors.tags = 'tooManyTags';
  else if (form.tags.some((tag) => tag.length > LIMITS.tag)) errors.tags = 'tagTooLong';
  if (form.notes.length > LIMITS.notes) errors.notes = 'tooLong';
  return errors;
}

/** The patch for `updateProject`. Empty optional fields are cleared, never stored as "". */
export function patchFromForm(form: DetailsForm): Partial<Project> {
  const optional = (value: string) => value.trim() || undefined;
  return {
    title: form.title.trim(),
    songTitle: optional(form.songTitle),
    artist: optional(form.artist),
    album: optional(form.album),
    genre: optional(form.genre),
    targetMember: optional(form.targetMember),
    difficulty: form.difficulty === 0 ? undefined : form.difficulty,
    tags: mergeTags([], form.tags),
    status: form.status,
    notes: form.notes.trim(),
  };
}

/* ------------------------------------------------------------------ */
/* Tags                                                                */
/* ------------------------------------------------------------------ */

/** Trims, drops a leading "#", collapses inner whitespace. */
export function normalizeTag(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim();
}

/** Comma (ASCII, full-width, ideographic) or a line break ends a tag. */
const TAG_SEPARATOR = /[,，、\n]/;

/**
 * Splits typed tag text. With `final` false the text after the last separator is
 * still being typed and is returned as `rest`.
 */
export function parseTagInput(input: string, final: boolean): { tags: string[]; rest: string } {
  const parts = input.split(TAG_SEPARATOR);
  const rest = final ? '' : (parts.pop() ?? '');
  return { tags: parts.map(normalizeTag).filter(Boolean), rest };
}

/** Appends new tags, skipping empties and case-insensitive duplicates; existing order is kept. */
export function mergeTags(existing: readonly string[], incoming: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...existing, ...incoming]) {
    const tag = normalizeTag(raw);
    const key = normalizeText(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

export type CollectionNameError = 'required' | 'tooLong' | 'duplicate';

export function validateCollectionName(name: string, existing: readonly Collection[]): CollectionNameError | null {
  const trimmed = name.trim();
  if (!trimmed) return 'required';
  if (trimmed.length > LIMITS.collectionName) return 'tooLong';
  const key = normalizeText(trimmed);
  if (existing.some((collection) => normalizeText(collection.name) === key)) return 'duplicate';
  return null;
}
