import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './globals.css';
import { AppShell } from '@/components/shell/app-shell';
import { BOOT_SCRIPT } from '@/stores/settings';
import { IS_STATIC_SITE, withBase } from '@/lib/base-path';
import { contentSecurityPolicy } from '@/lib/csp';

export const metadata: Metadata = {
  title: { default: 'Two-Eight', template: '%s · Two-Eight' },
  description: 'Your personal choreography studio. Watch. Break down. Repeat. Own it.',
  applicationName: 'Two-Eight',
  manifest: withBase('/manifest.webmanifest'),
  appleWebApp: { capable: true, title: 'Two-Eight', statusBarStyle: 'black-translucent' },
  formatDetection: { telephone: false, date: false, address: false, email: false },
  icons: {
    icon: [
      { url: withBase('/icons/icon.svg'), type: 'image/svg+xml' },
      { url: withBase('/icons/icon-192.png'), sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: withBase('/icons/apple-touch-icon.png'), sizes: '180x180' }],
  },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#181918',
  colorScheme: 'dark light',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko" data-theme="dark" suppressHydrationWarning>
      <head>
        {/* GitHub Pages cannot send headers, so the same policy travels in a meta tag there. */}
        {IS_STATIC_SITE ? <meta httpEquiv="Content-Security-Policy" content={contentSecurityPolicy({ meta: true })} /> : null}
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
      </head>
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
