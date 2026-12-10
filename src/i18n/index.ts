'use client';

import { resolveLanguage, useSettingsStore } from '@/stores/settings';
import type { Language } from '@/lib/types';
import { dictionaries, type Dictionary } from './dictionary';

/** The language the static HTML is prerendered in. Must match the boot script in `stores/settings.ts`. */
export const PRERENDER_LANGUAGE: Language = 'ko';

export function useLang(): Language {
  return useSettingsStore((state) => (state.hydrated ? resolveLanguage(state.settings.language) : PRERENDER_LANGUAGE));
}

/** The dictionary for the current language. Keys are type-checked; a missing key is a compile error. */
export function useT(): Dictionary {
  return dictionaries[useLang()];
}

/** For code outside React (toasts fired from async work). */
export function getT(): Dictionary {
  const state = useSettingsStore.getState();
  return dictionaries[state.hydrated ? resolveLanguage(state.settings.language) : PRERENDER_LANGUAGE];
}

export function getLang(): Language {
  const state = useSettingsStore.getState();
  return state.hydrated ? resolveLanguage(state.settings.language) : PRERENDER_LANGUAGE;
}

/** `fmt('{n} of {total}', { n: 2, total: 8 })` */
export function fmt(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

export type { Dictionary };
