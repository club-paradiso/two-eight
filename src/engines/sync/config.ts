/**
 * Cloud configuration. The client reads exactly two public values:
 *
 *   NEXT_PUBLIC_SUPABASE_URL       project URL
 *   NEXT_PUBLIC_SUPABASE_ANON_KEY  publishable / anon key (safe to ship; RLS is the gate)
 *
 * Without both, the whole sync module is inert: nothing is imported, nothing is requested.
 * A service-role / secret key must never be put here; if one is detected the module
 * refuses to consider the cloud configured.
 */

export interface CloudConfig {
  /** Origin only, no trailing slash. */
  url: string;
  anonKey: string;
}

export type CloudConfigProblem = 'missing' | 'bad-url' | 'insecure-url' | 'secret-key';

interface RawEnv {
  url: string | undefined;
  anonKey: string | undefined;
}

function readEnv(): RawEnv {
  // Written out literally: Next.js inlines `process.env.NEXT_PUBLIC_*` only for static member access.
  try {
    return {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    };
  } catch {
    return { url: undefined, anonKey: undefined };
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function decodeJwtRole(key: string): string | null {
  const parts = key.split('.');
  const payload = parts.length === 3 ? parts[1] : undefined;
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const parsed: unknown = JSON.parse(atob(padded));
    if (parsed && typeof parsed === 'object' && 'role' in parsed) {
      const role = (parsed as { role?: unknown }).role;
      return typeof role === 'string' ? role : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** True for keys that grant full access and must never reach a browser. */
export function looksLikeSecretKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const role = decodeJwtRole(key);
  return role === 'service_role' || role === 'supabase_admin';
}

export function inspectCloudConfig(env: RawEnv = readEnv()): { config: CloudConfig | null; problem: CloudConfigProblem | null } {
  const rawUrl = env.url?.trim();
  const anonKey = env.anonKey?.trim();
  if (!rawUrl || !anonKey) return { config: null, problem: 'missing' };
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { config: null, problem: 'bad-url' };
  }
  const isLocalDev = parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLocalDev) return { config: null, problem: 'insecure-url' };
  if (parsed.username || parsed.password) return { config: null, problem: 'bad-url' };
  if (looksLikeSecretKey(anonKey)) return { config: null, problem: 'secret-key' };
  return { config: { url: parsed.origin, anonKey }, problem: null };
}

/** The validated configuration, or null when the cloud is not (correctly) configured. */
export function readCloudConfig(): CloudConfig | null {
  return inspectCloudConfig().config;
}

/** Both env vars present, the URL is https (or http://localhost for development) and the key is a public one. */
export function isCloudConfigured(): boolean {
  return readCloudConfig() !== null;
}

export class CloudNotConfiguredError extends Error {
  constructor(public readonly problem: CloudConfigProblem) {
    super(
      problem === 'secret-key'
        ? 'A secret Supabase key was supplied where the public anon key belongs. Cloud sync stays off.'
        : 'Cloud sync is not configured.',
    );
    this.name = 'CloudNotConfiguredError';
  }
}
