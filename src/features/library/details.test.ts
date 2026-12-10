import { describe, expect, it } from 'vitest';
import type { Collection, Project } from '@/lib/types';
import {
  LIMITS,
  formFromProject,
  mergeTags,
  normalizeTag,
  parseTagInput,
  patchFromForm,
  validateCollectionName,
  validateDetails,
  type DetailsForm,
} from './details';

const base: Project = {
  id: 'p1',
  title: 'Chorus drill',
  tags: ['kpop'],
  status: 'learning',
  favorite: false,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
};

function form(patch: Partial<DetailsForm> = {}): DetailsForm {
  return { ...formFromProject(base), ...patch };
}

describe('details form', () => {
  it('starts from the project, with empty strings for missing optional fields', () => {
    expect(formFromProject({ ...base, artist: 'NewJeans', difficulty: 3 })).toMatchObject({
      title: 'Chorus drill',
      artist: 'NewJeans',
      songTitle: '',
      difficulty: 3,
      tags: ['kpop'],
    });
    expect(formFromProject(base).difficulty).toBe(0);
  });

  it('requires a title and limits lengths', () => {
    expect(validateDetails(form())).toEqual({});
    expect(validateDetails(form({ title: '   ' })).title).toBe('required');
    expect(validateDetails(form({ title: 'x'.repeat(LIMITS.title + 1) })).title).toBe('tooLong');
    expect(validateDetails(form({ artist: 'x'.repeat(LIMITS.field + 1) })).artist).toBe('tooLong');
    expect(validateDetails(form({ notes: 'x'.repeat(LIMITS.notes + 1) })).notes).toBe('tooLong');
    expect(validateDetails(form({ tags: ['x'.repeat(LIMITS.tag + 1)] })).tags).toBe('tagTooLong');
    expect(validateDetails(form({ tags: Array.from({ length: LIMITS.tags + 1 }, (_, i) => `t${i}`) })).tags).toBe('tooManyTags');
  });

  it('builds a patch that clears empty optional fields instead of storing blanks', () => {
    const patch = patchFromForm(form({ title: '  New title ', artist: '  ', songTitle: ' Song ', difficulty: 0, notes: ' note \n' }));
    expect(patch).toMatchObject({ title: 'New title', songTitle: 'Song', notes: 'note' });
    expect(patch.artist).toBeUndefined();
    expect(patch.difficulty).toBeUndefined();
    expect('artist' in patch).toBe(true); // present, so updateProject clears a previous value
    expect(patchFromForm(form({ difficulty: 4 })).difficulty).toBe(4);
  });
});

describe('tags', () => {
  it('normalises a tag', () => {
    expect(normalizeTag('  #K-Pop   dance ')).toBe('K-Pop dance');
    expect(normalizeTag('##')).toBe('');
  });

  it('splits typed text on commas (ASCII, full-width, ideographic) and line breaks', () => {
    expect(parseTagInput('a, b，c、d\ne', true)).toEqual({ tags: ['a', 'b', 'c', 'd', 'e'], rest: '' });
    expect(parseTagInput('kpop, chor', false)).toEqual({ tags: ['kpop'], rest: ' chor' });
    expect(parseTagInput('chor', false)).toEqual({ tags: [], rest: 'chor' });
    expect(parseTagInput(',,', true)).toEqual({ tags: [], rest: '' });
  });

  it('merges without case-insensitive duplicates and keeps order', () => {
    expect(mergeTags(['kpop', 'Chorus'], ['KPOP', 'break', '', 'chorus', '안무'])).toEqual(['kpop', 'Chorus', 'break', '안무']);
  });
});

describe('collection names', () => {
  const existing: Collection[] = [{ id: 'c1', name: 'Showcase set', projectIds: [], createdAt: 1, updatedAt: 1 }];

  it('requires a unique name within the limit', () => {
    expect(validateCollectionName('  ', existing)).toBe('required');
    expect(validateCollectionName('x'.repeat(LIMITS.collectionName + 1), existing)).toBe('tooLong');
    expect(validateCollectionName(' showcase SET ', existing)).toBe('duplicate');
    expect(validateCollectionName('토요일 수업', existing)).toBeNull();
  });
});
