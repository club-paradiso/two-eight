import type { MetadataRoute } from 'next';
import { IS_STATIC_SITE, withBase } from '@/lib/base-path';

export const dynamic = 'force-static';

/** The static export serves every page at a URL ending in a slash. */
const slash = IS_STATIC_SITE ? '/' : '';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: withBase('/'),
    name: 'Two-Eight',
    short_name: 'Two-Eight',
    description: 'Your personal choreography studio. Watch. Break down. Repeat. Own it.',
    start_url: withBase('/'),
    scope: withBase('/'),
    display: 'standalone',
    orientation: 'any',
    background_color: '#181918',
    theme_color: '#181918',
    lang: 'ko',
    categories: ['music', 'education', 'health'],
    icons: [
      { src: withBase('/icons/icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: withBase('/icons/icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: withBase('/icons/icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: withBase('/icons/icon.svg'), sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
    shortcuts: [
      { name: '영상 가져오기 / Import', short_name: 'Import', url: withBase(`/import${slash}`) },
      { name: '라이브러리 / Library', short_name: 'Library', url: withBase(`/library${slash}`) },
    ],
  };
}
