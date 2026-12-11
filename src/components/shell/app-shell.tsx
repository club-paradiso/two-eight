'use client';

import clsx from 'clsx';
import { CalendarCheck, ChartNoAxesColumn, Library, Plus, Settings2, WifiOff } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Toaster, toast } from '@/components/ui/toast';
import { getDB } from '@/engines/storage/db';
import { useCloudSyncRunner } from '@/hooks/use-cloud-sync';
import { useOnline } from '@/hooks/use-env';
import { getT, useT } from '@/i18n';
import { applyDocumentSettings, useSettingsStore } from '@/stores/settings';
import { withBase } from '@/lib/base-path';
import { Notice } from '../ui/controls';
import { Wordmark } from './logo';

const NAV = [
  { href: '/', key: 'today', icon: CalendarCheck },
  { href: '/library', key: 'library', icon: Library },
  { href: '/import', key: 'import', icon: Plus },
  { href: '/progress', key: 'progress', icon: ChartNoAxesColumn },
  { href: '/settings', key: 'settings', icon: Settings2 },
] as const;

function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

/** Registers the service worker in production and offers a reload when a new version is waiting. */
/** With theme "system", follow the OS switching between light and dark while the app is open. */
function useSystemThemeFollow(): void {
  const theme = useSettingsStore((state) => state.settings.theme);
  useEffect(() => {
    if (theme !== 'system' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => applyDocumentSettings(useSettingsStore.getState().settings);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [theme]);
}

function useServiceWorker(): void {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    let cancelled = false;
    const hadController = Boolean(navigator.serviceWorker.controller);

    const offer = (registration: ServiceWorkerRegistration) => {
      const waiting = registration.waiting;
      if (!waiting || cancelled) return;
      const t = getT();
      toast.info(t.shell.updateReady, {
        sticky: true,
        action: { label: t.shell.updateAction, onClick: () => waiting.postMessage({ type: 'SKIP_WAITING' }) },
      });
    };

    navigator.serviceWorker
      .register(withBase('/sw.js'), { scope: withBase('/') })
      .then((registration) => {
        if (registration.waiting && hadController) offer(registration);
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          installing?.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) offer(registration);
          });
        });
      })
      .catch(() => {
        /* Offline support is an enhancement; the app works without it. */
      });

    let reloaded = false;
    const onControllerChange = () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);
}

function OfflineBanner() {
  const online = useOnline();
  const t = useT();
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) wasOffline.current = true;
    else if (wasOffline.current) {
      wasOffline.current = false;
      toast.success(getT().shell.backOnline);
    }
  }, [online]);
  if (online) return null;
  return (
    <div role="status" className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2 text-[13px] leading-5 text-ink-2">
      <WifiOff className="size-4 shrink-0 text-warning" aria-hidden />
      <span>{t.shell.offline}</span>
    </div>
  );
}

function StorageGuard() {
  const t = useT();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    getDB().catch(() => setBlocked(true));
  }, []);
  if (!blocked) return null;
  return (
    <div className="px-4 pt-3">
      <Notice tone="warning" title={t.shell.storageUnavailableTitle}>
        {t.shell.storageUnavailableBody}
      </Notice>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  const t = useT();
  const hydrate = useSettingsStore((state) => state.hydrate);
  // The studio is immersive: the video gets the whole screen and brings its own top bar.
  const immersive = pathname.startsWith('/studio');

  useEffect(() => {
    hydrate();
  }, [hydrate]);
  useServiceWorker();
  useSystemThemeFollow();
  useCloudSyncRunner();

  return (
    <>
      <a
        href="#main"
        className="sr-only z-[90] rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        {t.nav.skip}
      </a>

      {immersive ? null : (
        <nav
          aria-label={t.nav.label}
          className="fixed inset-y-0 left-0 z-30 hidden w-[212px] flex-col border-r border-line bg-canvas pl-safe lg:flex"
        >
          <Link href="/" className="flex h-16 items-center px-5 text-ink" aria-label="Two-Eight">
            <Wordmark />
          </Link>
          <ul className="flex flex-1 flex-col gap-0.5 px-3 pt-2">
            {NAV.map(({ href, key, icon: Icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className={clsx(
                      'relative flex h-10 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors',
                      active ? 'bg-surface text-ink' : 'text-ink-2 hover:bg-surface hover:text-ink',
                    )}
                  >
                    {active ? <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-accent-text" /> : null}
                    <Icon className="size-[18px]" aria-hidden />
                    {t.nav[key]}
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="px-5 pb-5 text-xs leading-5 text-ink-3">{t.brand.slogan}</p>
        </nav>
      )}

      <div className={clsx('flex min-h-dvh flex-col', immersive ? '' : 'lg:pl-[212px]')}>
        <OfflineBanner />
        <StorageGuard />
        <main
          id="main"
          tabIndex={-1}
          className={clsx('flex-1 outline-none', immersive ? '' : 'pb-[calc(4rem+env(safe-area-inset-bottom,0px))] lg:pb-0')}
        >
          {children}
        </main>
      </div>

      {immersive ? null : (
        <nav
          aria-label={t.nav.label}
          className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-canvas/95 pb-safe backdrop-blur-sm lg:hidden landscape-short:hidden"
        >
          <ul className="mx-auto flex h-14 max-w-xl items-stretch">
            {NAV.map(({ href, key, icon: Icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={href} className="flex-1">
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className={clsx(
                      'relative flex h-full flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                      active ? 'text-ink' : 'text-ink-3',
                    )}
                  >
                    {active ? <span aria-hidden className="absolute top-0 h-0.5 w-8 rounded-full bg-accent-text" /> : null}
                    <Icon className="size-5" aria-hidden />
                    <span>{t.nav[key]}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <Toaster />
    </>
  );
}

/** Standard page frame for the non-studio screens. */
export function Page({ title, eyebrow, action, children, wide }: { title: string; eyebrow?: string; action?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={clsx('mx-auto w-full px-4 pb-10 pt-safe sm:px-6 lg:px-10', wide ? 'max-w-7xl' : 'max-w-5xl')}>
      <header className="flex min-h-16 items-end justify-between gap-4 pb-4 pt-5 lg:pt-8">
        <div className="min-w-0">
          {eyebrow ? <p className="eyebrow mb-1.5">{eyebrow}</p> : null}
          <h1 className="text-[26px] font-semibold leading-8 tracking-tight sm:text-3xl">{title}</h1>
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </header>
      {children}
    </div>
  );
}
