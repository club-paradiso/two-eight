'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { detectCapabilities, type Capabilities } from '@/engines/capabilities';

function subscribeOnline(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

/** `navigator.onLine`. True on the server so the offline banner never flashes during hydration. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (callback) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', callback);
      return () => list.removeEventListener('change', callback);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

const noopSubscribe = () => () => {};

// detectCapabilities() returns a fresh object on every call; keep one snapshot per page load
// so useSyncExternalStore sees a stable value. (Connectivity has its own hook: useOnline.)
let capabilitySnapshot: Capabilities | null = null;
function getCapabilitySnapshot(): Capabilities {
  capabilitySnapshot ??= detectCapabilities();
  return capabilitySnapshot;
}

/** Feature-detected capabilities. `null` during prerender and hydration. */
export function useCapabilities(): Capabilities | null {
  return useSyncExternalStore(noopSubscribe, getCapabilitySnapshot, () => null);
}

/** True after the first client render. Use to gate UI that depends on browser-only state. */
export function useMounted(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

/** Re-renders on an interval, for "3 minutes ago" style labels. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
