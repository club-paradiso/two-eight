import { afterEach, describe, expect, it } from 'vitest';
import { inspectCloudConfig, isCloudConfigured, looksLikeSecretKey } from './config';
import { isValidBlobKey, mediaObjectPath, normalizeEmail, normalizeOtp } from './validation';

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (payload: unknown) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`;

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

describe('cloud configuration', () => {
  it('is off unless both public values are set', () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(isCloudConfigured()).toBe(false);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
    expect(isCloudConfigured()).toBe(false);
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = jwt({ role: 'anon' });
    expect(isCloudConfigured()).toBe(true);
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = '   ';
    expect(isCloudConfigured()).toBe(false);
  });

  it('accepts https (and http only for localhost), and keeps the origin only', () => {
    const key = 'sb_publishable_abc';
    expect(inspectCloudConfig({ url: 'https://abc.supabase.co/', anonKey: key }).config).toEqual({ url: 'https://abc.supabase.co', anonKey: key });
    expect(inspectCloudConfig({ url: 'http://localhost:54321', anonKey: key }).config?.url).toBe('http://localhost:54321');
    expect(inspectCloudConfig({ url: 'http://abc.supabase.co', anonKey: key }).problem).toBe('insecure-url');
    expect(inspectCloudConfig({ url: 'not a url', anonKey: key }).problem).toBe('bad-url');
    expect(inspectCloudConfig({ url: 'https://user:pw@abc.supabase.co', anonKey: key }).problem).toBe('bad-url');
  });

  it('refuses a service-role or secret key in the browser', () => {
    expect(looksLikeSecretKey(jwt({ role: 'service_role' }))).toBe(true);
    expect(looksLikeSecretKey('sb_secret_123')).toBe(true);
    expect(looksLikeSecretKey(jwt({ role: 'anon' }))).toBe(false);
    expect(looksLikeSecretKey('sb_publishable_123')).toBe(false);
    expect(inspectCloudConfig({ url: 'https://abc.supabase.co', anonKey: jwt({ role: 'service_role' }) })).toEqual({ config: null, problem: 'secret-key' });
  });
});

describe('input validation', () => {
  it('blob keys can never navigate the storage path', () => {
    for (const bad of ['', '.', '..', 'a/b', '../x', 'a\\b', 'x'.repeat(129), 'é']) expect(isValidBlobKey(bad), bad).toBe(false);
    for (const good of ['blob-1', 'a.b:c_d', '0f3c']) expect(isValidBlobKey(good), good).toBe(true);
  });

  it('object paths are <uuid>/<blobKey>', () => {
    expect(mediaObjectPath('00000000-0000-4000-8000-0000000000a1', 'blob-1')).toBe('00000000-0000-4000-8000-0000000000a1/blob-1');
    expect(() => mediaObjectPath('someone', 'blob-1')).toThrow();
    expect(() => mediaObjectPath('00000000-0000-4000-8000-0000000000a1', '..')).toThrow();
  });

  it('normalises emails and one-time codes', () => {
    expect(normalizeEmail(' A@B.co ')).toBe('a@b.co');
    expect(normalizeEmail('a@b')).toBeNull();
    expect(normalizeEmail('a b@c.d')).toBeNull();
    expect(normalizeOtp(' 123 456 ')).toBe('123456');
    expect(normalizeOtp('12345')).toBeNull();
    expect(normalizeOtp('12345a')).toBeNull();
  });
});
