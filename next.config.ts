import type { NextConfig } from 'next';
import { contentSecurityPolicy } from './src/lib/csp';

const isProd = process.env.NODE_ENV === 'production';

/**
 * DEPLOY_TARGET=pages builds a fully static site for GitHub Pages (see scripts/build-pages.mjs):
 * `output: 'export'`, served under /<repo>. No server means no custom headers and no API routes.
 */
const isPages = process.env.DEPLOY_TARGET === 'pages';
const basePath = isPages ? (process.env.PAGES_BASE_PATH ?? '').replace(/\/+$/, '') : '';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), browsing-topics=()',
  },
  ...(isProd ? [{ key: 'Content-Security-Policy', value: contentSecurityPolicy() }] : []),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  ...(isPages
    ? {
        output: 'export',
        basePath,
        // Pages answers /library/ with library/index.html and redirects /library; one canonical URL avoids cached redirects.
        trailingSlash: true,
        images: { unoptimized: true },
        env: { NEXT_PUBLIC_BASE_PATH: basePath, NEXT_PUBLIC_STATIC_SITE: '1' },
      }
    : {
        async headers() {
          return [
            { source: '/:path*', headers: securityHeaders },
            {
              source: '/sw.js',
              headers: [
                { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
                { key: 'Service-Worker-Allowed', value: '/' },
              ],
            },
            {
              source: '/(mediapipe|models)/:path*',
              headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
            },
          ];
        },
      }),
};

export default nextConfig;
