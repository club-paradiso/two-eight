import { describe, expect, it } from 'vitest';
import { sanitizeSettings } from '@/engines/storage/backup';
import { dictionaries } from '@/i18n/dictionary';
import { RATE_OPTIONS, REST_OPTIONS, joinList, plural, withCurrent } from './text';

describe('plural', () => {
  const forms = { one: '{n} video', other: '{n} videos' };
  it('picks English singular / plural', () => {
    expect(plural(forms, 1, 'en')).toBe('1 video');
    expect(plural(forms, 0, 'en')).toBe('0 videos');
    expect(plural(forms, 3, 'en')).toBe('3 videos');
  });

  it('always uses the other form in Korean', () => {
    expect(plural({ one: 'x{n}', other: '영상 {n}개' }, 1, 'ko')).toBe('영상 1개');
  });
});

describe('joinList', () => {
  it('joins with the language’s conjunction', () => {
    expect(joinList(['a'], 'en')).toBe('a');
    expect(joinList([], 'en')).toBe('');
    expect(joinList(['a', 'b', 'c'], 'en')).toBe('a, b, and c');
    expect(joinList(['가', '나'], 'ko')).toContain('나');
  });
});

describe('withCurrent', () => {
  it('adds a stored value that is not a preset, keeping order', () => {
    expect(withCurrent([0.5, 1], 0.65)).toEqual([0.5, 0.65, 1]);
    expect(withCurrent([0.5, 1], 1)).toEqual([0.5, 1]);
    expect(withCurrent([0.5, 1], Number.NaN)).toEqual([0.5, 1]);
  });
});

describe('option lists', () => {
  it('only offer values sanitizeSettings keeps', () => {
    for (const rate of RATE_OPTIONS) expect(sanitizeSettings({ defaultRate: rate }).defaultRate).toBe(rate);
    for (const rest of REST_OPTIONS) expect(sanitizeSettings({ restBetweenLoopsSec: rest }).restBetweenLoopsSec).toBe(rest);
  });
});

describe('settings dictionary', () => {
  it('has the same keys in English and Korean, with no empty strings', () => {
    const walk = (en: unknown, ko: unknown, path: string) => {
      if (typeof en === 'string') {
        expect(typeof ko, path).toBe('string');
        expect((ko as string).trim().length, path).toBeGreaterThan(0);
        return;
      }
      if (Array.isArray(en)) {
        expect(Array.isArray(ko), path).toBe(true);
        expect((ko as unknown[]).length, path).toBe(en.length);
        return;
      }
      if (en && typeof en === 'object') {
        expect(Object.keys(ko as object).sort(), path).toEqual(Object.keys(en).sort());
        for (const key of Object.keys(en)) walk((en as Record<string, unknown>)[key], (ko as Record<string, unknown>)[key], `${path}.${key}`);
      }
    };
    walk(dictionaries.en.settings, dictionaries.ko.settings, 'settings');
  });

  it('keeps the same placeholders in both languages', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const walk = (en: unknown, ko: unknown, path: string) => {
      if (typeof en === 'string') {
        expect(placeholders(ko as string), path).toEqual(placeholders(en));
        return;
      }
      if (en && typeof en === 'object' && !Array.isArray(en)) {
        for (const key of Object.keys(en)) walk((en as Record<string, unknown>)[key], (ko as Record<string, unknown>)[key], `${path}.${key}`);
      }
    };
    walk(dictionaries.en.settings, dictionaries.ko.settings, 'settings');
  });
});
