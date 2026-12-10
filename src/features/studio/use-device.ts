'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { PlaybackController } from '@/engines/playback/controller';

/**
 * Browser integrations that make hands-free practice work: keep the screen awake while playing,
 * hardware / lock-screen media keys, and full screen. Each one is feature-detected; nothing is
 * shown for a capability the browser lacks.
 */

type WakeLockSentinelLike = { release(): Promise<void>; addEventListener(type: 'release', cb: () => void): void };
type WakeLockNavigator = Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };

export function isWakeLockSupported(): boolean {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

/** Holds a screen wake lock while `active`; re-acquires it when the page becomes visible again. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !isWakeLockSupported()) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let disposed = false;
    const acquire = async () => {
      if (disposed || document.visibilityState !== 'visible' || sentinel) return;
      try {
        const lock = await (navigator as WakeLockNavigator).wakeLock!.request('screen');
        if (disposed) {
          void lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
        lock.addEventListener('release', () => {
          if (sentinel === lock) sentinel = null;
        });
      } catch {
        /* denied (battery saver, not visible): the screen may dim, practice still works */
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => undefined);
      sentinel = null;
    };
  }, [active]);
}

/** Lock-screen / headset / keyboard media keys drive the transport. */
export function useMediaSession(controller: PlaybackController | null, title: string, artist: string | undefined): void {
  useEffect(() => {
    if (!controller || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    try {
      session.metadata = new MediaMetadata({ title, artist: artist ?? '', album: 'Two-Eight' });
    } catch {
      /* MediaMetadata missing */
    }
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => void controller.play()],
      ['pause', () => controller.pause()],
      ['seekbackward', (details) => controller.seekBy(-(details.seekOffset ?? 5))],
      ['seekforward', (details) => controller.seekBy(details.seekOffset ?? 5)],
      ['seekto', (details) => {
        if (typeof details.seekTime === 'number') controller.seek(details.seekTime);
      }],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* action not supported by this browser */
      }
    }
    const off = controller.subscribe(() => {
      const snap = controller.getSnapshot();
      session.playbackState = snap.wantsPlay ? 'playing' : 'paused';
    });
    return () => {
      off();
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {
          /* ignore */
        }
      }
    };
  }, [controller, title, artist]);
}

function subscribeFullscreen(cb: () => void): () => void {
  document.addEventListener('fullscreenchange', cb);
  document.addEventListener('webkitfullscreenchange', cb);
  return () => {
    document.removeEventListener('fullscreenchange', cb);
    document.removeEventListener('webkitfullscreenchange', cb);
  };
}

type FsDocument = Document & { webkitFullscreenElement?: Element | null; webkitFullscreenEnabled?: boolean; webkitExitFullscreen?: () => void };
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => void };

export function useFullscreen(target: HTMLElement | null) {
  const supported = useSyncExternalStore(
    () => () => {},
    () => Boolean(document.fullscreenEnabled || (document as FsDocument).webkitFullscreenEnabled),
    () => false,
  );
  const active = useSyncExternalStore(
    subscribeFullscreen,
    () => Boolean(document.fullscreenElement || (document as FsDocument).webkitFullscreenElement),
    () => false,
  );
  const toggle = useCallback(() => {
    const doc = document as FsDocument;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => undefined);
      else doc.webkitExitFullscreen?.();
      return;
    }
    const el = target as FsElement | null;
    if (!el) return;
    if (el.requestFullscreen) void el.requestFullscreen().catch(() => undefined);
    else el.webkitRequestFullscreen?.();
  }, [target]);
  return { supported, active, toggle };
}

/** Seconds practised, refreshed once a second for the header. */
export function usePolled<T>(read: () => T, intervalMs = 1000): T {
  const [value, setValue] = useState(read);
  useEffect(() => {
    const timer = window.setInterval(() => setValue(read()), intervalMs);
    return () => window.clearInterval(timer);
  }, [read, intervalMs]);
  return value;
}
