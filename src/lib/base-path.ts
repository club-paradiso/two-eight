/**
 * Where the app is mounted. Empty on a normal server or domain root; "/two-eight" on GitHub Pages.
 * Set at build time (see next.config.ts), so it is inlined into the bundle.
 */
export const BASE_PATH: string = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

/** True for the static GitHub Pages build: no server routes exist, so features that need one are off. */
export const IS_STATIC_SITE: boolean = process.env.NEXT_PUBLIC_STATIC_SITE === '1';

/** Prefix an absolute in-app path ("/sw.js") with the base path. Use for raw URLs that bypass next/link. */
export function withBase(path: string): string {
  return `${BASE_PATH}${path.startsWith('/') ? path : `/${path}`}`;
}
