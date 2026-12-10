import { locale } from '@/lib/format';
import type { Language } from '@/lib/types';

/** Singular / plural template pair. Korean uses `other` for every count. */
export interface PluralForms {
  one: string;
  other: string;
}

export function plural(forms: PluralForms, n: number, language: Language): string {
  const category = new Intl.PluralRules(locale(language)).select(n);
  return (category === 'one' ? forms.one : forms.other).replace(/\{n\}/g, String(n));
}

/** "a, b and c" / "a, b 및 c". */
export function joinList(items: readonly string[], language: Language): string {
  if (items.length <= 1) return items[0] ?? '';
  return new Intl.ListFormat(locale(language), { style: 'long', type: 'conjunction' }).format(items);
}

/** Choice lists that always contain the stored value, so a control never shows "nothing selected". */
export function withCurrent(options: readonly number[], current: number): number[] {
  const all = Number.isFinite(current) ? [...options, current] : [...options];
  return [...new Set(all)].sort((a, b) => a - b);
}

export const RATE_OPTIONS = [0.25, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.25, 1.5, 2] as const;
export const REST_OPTIONS = [0, 1, 2, 3, 5, 8, 10, 15, 20, 30, 60] as const;
