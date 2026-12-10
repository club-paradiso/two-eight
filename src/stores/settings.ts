'use client';

import { create } from 'zustand';
import { sanitizeSettings } from '@/engines/storage/backup';
import { DEFAULT_SETTINGS, type Language, type Settings } from '@/lib/types';

/**
 * Settings live in localStorage: they are tiny, and reading them synchronously
 * lets theme and language be applied before first paint (see the inline script
 * in the root layout) without waiting for IndexedDB.
 */

export const SETTINGS_KEY = 'two-eight:settings';

interface SettingsStore {
  settings: Settings;
  /** False during SSR and the first client render, so markup matches the server. */
  hydrated: boolean;
  hydrate(): void;
  update(patch: Partial<Settings>): void;
  replace(settings: Settings): void;
  dismiss(key: string): void;
}

function read(): Settings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return sanitizeSettings(JSON.parse(raw) as Partial<Settings>);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function write(settings: Settings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode / quota: settings stay in memory for this session */
  }
}

export function resolveLanguage(setting: Settings['language']): Language {
  if (setting === 'ko' || setting === 'en') return setting;
  if (typeof navigator === 'undefined') return 'ko';
  const preferred = navigator.languages?.[0] ?? navigator.language ?? 'ko';
  return preferred.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

export function resolveTheme(setting: Settings['theme']): 'dark' | 'light' {
  if (setting === 'dark' || setting === 'light') return setting;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Mirrors the inline boot script: keeps <html> attributes in sync after a change. */
export function applyDocumentSettings(settings: Settings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const theme = resolveTheme(settings.theme);
  root.dataset.theme = theme;
  root.lang = resolveLanguage(settings.language);
  if (settings.motion === 'reduce') root.dataset.motion = 'reduce';
  else delete root.dataset.motion;
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', theme === 'dark' ? '#181918' : '#F5F5F0');
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  hydrated: false,
  hydrate() {
    if (get().hydrated) return;
    const settings = read();
    applyDocumentSettings(settings);
    delete document.documentElement.dataset.i18nPending;
    set({ settings, hydrated: true });
  },
  update(patch) {
    const settings = sanitizeSettings({ ...get().settings, ...patch, updatedAt: Date.now() });
    write(settings);
    applyDocumentSettings(settings);
    set({ settings });
  },
  replace(next) {
    const settings = sanitizeSettings(next);
    write(settings);
    applyDocumentSettings(settings);
    set({ settings });
  },
  dismiss(key) {
    get().update({ dismissed: { ...get().settings.dismissed, [key]: true } });
  },
}));

export function useSettings(): Settings {
  return useSettingsStore((state) => state.settings);
}

/**
 * Inline, render-blocking boot script. Runs before React so the first paint already has
 * the right theme, and hides text for one frame when the stored language is not the
 * prerendered one (Korean) instead of flashing the wrong language.
 */
export const BOOT_SCRIPT = `(function(){try{var r=document.documentElement,s={};try{s=JSON.parse(localStorage.getItem(${JSON.stringify(
  SETTINGS_KEY,
)})||'{}')||{}}catch(e){}var t=s.theme;if(t!=='dark'&&t!=='light'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}r.dataset.theme=t;var l=s.language;if(l!=='ko'&&l!=='en'){var n=(navigator.languages&&navigator.languages[0])||navigator.language||'ko';l=n.toLowerCase().indexOf('ko')===0?'ko':'en'}r.lang=l;if(l!=='ko'){r.dataset.i18nPending='1';setTimeout(function(){delete r.dataset.i18nPending},1500)}if(s.motion==='reduce'){r.dataset.motion='reduce'}var m=document.querySelector('meta[name="theme-color"]');if(m){m.setAttribute('content',t==='dark'?'#181918':'#F5F5F0')}}catch(e){}})();`;
