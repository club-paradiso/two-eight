/**
 * MediaPipe Tasks Vision 1.3.0 ships a usage logger that POSTs inference counts and latencies
 * (no image data) to https://odml.pa.googleapis.com/v1/log every 60 s and on close. The product
 * rule is "no network except our own origin", so that request is refused before it leaves:
 *
 *  - inside the pose worker (a scope that only runs MediaPipe) every cross-origin fetch is refused;
 *  - on the main thread (fallback backend) only the known telemetry host is refused, so the rest
 *    of the app is unaffected.
 *
 * The production CSP (`connect-src 'self' …`) would block it too; this guard also covers dev
 * and any page without that CSP. Refused requests are counted and reported in estimator stats.
 */

export const MEDIAPIPE_TELEMETRY_HOSTS: readonly string[] = ['odml.pa.googleapis.com'];

export interface NetworkGuard {
  readonly blocked: number;
  readonly blockedHosts: readonly string[];
}

interface FetchScope {
  fetch: typeof fetch;
}

const GUARD_KEY = Symbol.for('two-eight.pose.network-guard');

/**
 * Wraps `scope.fetch`. `allow(url)` decides per request; refused requests reject with a
 * TypeError (what fetch does for a network failure), so callers treat them as offline.
 * Idempotent per scope: the first installation wins and is returned again.
 */
export function installNetworkGuard(scope: FetchScope, allow: (url: URL) => boolean, base: string): NetworkGuard {
  const tagged = scope as FetchScope & { [GUARD_KEY]?: NetworkGuard };
  const existing = tagged[GUARD_KEY];
  if (existing) return existing;
  const original = scope.fetch.bind(scope);
  const hosts = new Set<string>();
  const state = {
    blocked: 0,
    get blockedHosts() {
      return Array.from(hosts);
    },
  };
  scope.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL | null = null;
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      url = new URL(raw, base);
    } catch {
      url = null;
    }
    if (url && !allow(url)) {
      state.blocked += 1;
      hosts.add(url.host);
      return Promise.reject(new TypeError(`Blocked off-device request to ${url.host} (pose engine network guard)`));
    }
    return original(input, init);
  }) as typeof fetch;
  tagged[GUARD_KEY] = state;
  return state;
}

export function sameOriginOnly(origin: string): (url: URL) => boolean {
  return (url) => url.origin === origin || url.protocol === 'blob:' || url.protocol === 'data:';
}

export function denyTelemetryHosts(url: URL): boolean {
  return !MEDIAPIPE_TELEMETRY_HOSTS.includes(url.hostname);
}
