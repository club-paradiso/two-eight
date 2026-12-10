import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'Two-Eight',
    short_name: 'Two-Eight',
    description: 'Your personal choreography studio. Watch. Break down. Repeat. Own it.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#181918',
    theme_color: '#181918',
    lang: 'ko',
    categories: ['music', 'education', 'health'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
    shortcuts: [
      { name: '영상 가져오기 / Import', short_name: 'Import', url: '/import' },
      { name: '라이브러리 / Library', short_name: 'Library', url: '/library' },
    ],
  };
}
