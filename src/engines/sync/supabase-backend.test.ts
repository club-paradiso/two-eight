import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudNotConfiguredError } from './config';
import { MEDIA_BUCKET, createSupabaseBackend, type SupabaseBackend, type SupabaseClientLike, type UploadStateStore } from './supabase-backend';
import { gate } from './testing/fakes';
import { ALICE } from './testing/fixtures';
import { FakeTusServer } from './testing/tus-server';
import { TUS_CHUNK_SIZE } from './tus';
import { SyncRemoteError } from './types';
import { SyncInputError } from './validation';

/* ------------------------------------------------------------------ */
/* A fake of the supabase-js surface the backend uses                  */
/* ------------------------------------------------------------------ */

interface Call {
  kind: string;
  args: unknown[];
}

interface Result {
  data: unknown;
  error: { message: string; code?: string } | null;
}

interface FakeSession {
  access_token: string;
  user: { id: string; email?: string | null } | null;
}

function fakeClient() {
  const calls: Call[] = [];
  const state = {
    session: { access_token: 'access-1', user: { id: ALICE.id, email: ALICE.email } } as FakeSession | null,
    objects: new Map<string, number>(),
    selectResult: { data: [], error: null } as Result,
    rpcResult: { data: [], error: null } as Result,
    removeError: null as { message: string } | null,
    authListener: null as ((event: string, session: FakeSession | null) => void) | null,
  };

  function thenable<T extends object>(target: T, kind: string, args: () => unknown[], result: () => Result): T & PromiseLike<Result> {
    return Object.assign(target, {
      then<A = Result, B = never>(onOk?: ((value: Result) => A | PromiseLike<A>) | null, onErr?: ((reason: unknown) => B | PromiseLike<B>) | null) {
        calls.push({ kind, args: args() });
        return Promise.resolve(result()).then(onOk, onErr);
      },
    });
  }

  const client: SupabaseClientLike = {
    from(table: string) {
      return {
        select(columns: string) {
          const chain: unknown[] = [['from', table], ['select', columns]];
          const query = {
            eq(column: string, value: string) {
              chain.push(['eq', column, value]);
              return q;
            },
            gt(column: string, value: number) {
              chain.push(['gt', column, value]);
              return q;
            },
            order(column: string, options: { ascending: boolean }) {
              chain.push(['order', column, options]);
              return q;
            },
            limit(count: number) {
              chain.push(['limit', count]);
              return q;
            },
            abortSignal(signal: AbortSignal) {
              chain.push(['abortSignal', signal]);
              return q;
            },
          };
          const q = thenable(query, 'select', () => chain, () => state.selectResult);
          return q;
        },
      };
    },
    rpc(fn: string, args?: Record<string, unknown>) {
      const chain: unknown[] = [fn, args];
      const call = {
        abortSignal(signal: AbortSignal) {
          chain.push(['abortSignal', signal]);
          return r;
        },
      };
      const r = thenable(call, 'rpc', () => chain, () => (fn === 'push_records' ? state.rpcResult : { data: null, error: null }));
      return r;
    },
    auth: {
      async getSession() {
        return { data: { session: state.session }, error: null };
      },
      async signInWithOtp(credentials) {
        calls.push({ kind: 'signInWithOtp', args: [credentials] });
        return { error: null };
      },
      async verifyOtp(params) {
        calls.push({ kind: 'verifyOtp', args: [params] });
        if (params.token !== '123456') return { data: { session: null }, error: { message: 'Token has expired or is invalid', code: 'otp_expired' } };
        return { data: { session: state.session }, error: null };
      },
      async signOut(options) {
        calls.push({ kind: 'signOut', args: [options] });
        return { error: null };
      },
      onAuthStateChange(callback) {
        state.authListener = callback;
        return { data: { subscription: { unsubscribe: () => calls.push({ kind: 'unsubscribe', args: [] }) } } };
      },
    },
    storage: {
      from(bucket: string) {
        return {
          async list(path?: string, options?: { limit?: number; offset?: number; search?: string }) {
            calls.push({ kind: 'list', args: [bucket, path, options] });
            const prefix = `${path ?? ''}/`;
            const data = [...state.objects.entries()]
              .filter(([name]) => name.startsWith(prefix))
              .map(([name, size]) => ({ name: name.slice(prefix.length), id: `id-${name}`, metadata: { size } }))
              .filter((entry) => !options?.search || entry.name.includes(options.search))
              .slice(0, options?.limit ?? 100);
            return { data, error: null };
          },
          async remove(paths: string[]) {
            calls.push({ kind: 'remove', args: [bucket, paths] });
            if (state.removeError) return { data: null, error: state.removeError };
            for (const p of paths) state.objects.delete(p);
            return { data: [], error: null };
          },
          async createSignedUrl(path: string, expiresIn: number) {
            calls.push({ kind: 'createSignedUrl', args: [bucket, path, expiresIn] });
            return { data: { signedUrl: `https://example.test/sign/${path}?e=${expiresIn}` }, error: null };
          },
        };
      },
    },
  };
  return { client, calls, state };
}

function memoryUploadState(): UploadStateStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
    delete: async (key) => {
      map.delete(key);
    },
  };
}

let server: FakeTusServer;
let fake: ReturnType<typeof fakeClient>;
let uploadState: ReturnType<typeof memoryUploadState>;
let backend: SupabaseBackend;

beforeEach(async () => {
  server = new FakeTusServer();
  await server.start();
  fake = fakeClient();
  uploadState = memoryUploadState();
  backend = await createSupabaseBackend({
    client: fake.client,
    config: { url: server.origin, anonKey: 'anon-public-key' },
    uploadState,
  });
});

afterEach(async () => {
  await server.stop();
});

/* ------------------------------------------------------------------ */
/* records                                                             */
/* ------------------------------------------------------------------ */

describe('remote adapter', () => {
  it('pulls by cursor, scoped to the expected account, cancellable', async () => {
    fake.state.selectResult = {
      data: [
        { store: 'projects', id: 'p1', updated_at: 100, deleted_at: null, data: { id: 'p1' }, seq: 7 },
        // PostgREST may send bigint as a string; both read the same.
        { store: 'projects', id: 'p2', updated_at: '200', deleted_at: '250', data: { id: 'p2' }, seq: '8' },
      ],
      error: null,
    };
    const signal = new AbortController().signal;
    const rows = await backend.remote.pull(5, 50, { userId: ALICE.id, signal });
    expect(rows).toEqual([
      { store: 'projects', id: 'p1', updatedAt: 100, deletedAt: null, data: { id: 'p1' }, seq: 7 },
      { store: 'projects', id: 'p2', updatedAt: 200, deletedAt: 250, data: { id: 'p2' }, seq: 8 },
    ]);
    expect(fake.calls.at(-1)).toEqual({
      kind: 'select',
      args: [
        ['from', 'records'],
        ['select', 'store,id,updated_at,deleted_at,data,seq'],
        ['gt', 'seq', 5],
        ['eq', 'user_id', ALICE.id],
        ['order', 'seq', { ascending: true }],
        ['limit', 50],
        ['abortSignal', signal],
      ],
    });
  });

  it('pushes through push_records with snake_case rows and the expected user', async () => {
    fake.state.rpcResult = {
      data: [
        { store: 'projects', id: 'p1', accepted: true, seq: 11 },
        { store: 'projects', id: 'p2', accepted: false, seq: '9' },
        { nonsense: true },
      ],
      error: null,
    };
    const results = await backend.remote.push(
      [
        { store: 'projects', id: 'p1', updatedAt: 100, deletedAt: null, data: { id: 'p1' } },
        { store: 'projects', id: 'p2', updatedAt: 100, deletedAt: 100, data: { id: 'p2' } },
      ],
      { userId: ALICE.id },
    );
    expect(results).toEqual([
      { store: 'projects', id: 'p1', accepted: true, seq: 11 },
      { store: 'projects', id: 'p2', accepted: false, seq: 9 },
    ]);
    expect(fake.calls.at(-1)).toEqual({
      kind: 'rpc',
      args: [
        'push_records',
        {
          rows: [
            { store: 'projects', id: 'p1', updated_at: 100, deleted_at: null, data: { id: 'p1' } },
            { store: 'projects', id: 'p2', updated_at: 100, deleted_at: 100, data: { id: 'p2' } },
          ],
          expected_user: ALICE.id,
        },
      ],
    });
  });

  it('turns backend errors into SyncRemoteError with the backend code', async () => {
    fake.state.rpcResult = { data: null, error: { message: 'push_records: the session belongs to a different user', code: '28000' } };
    const error = await backend.remote.push([{ store: 'projects', id: 'p', updatedAt: 1, deletedAt: null, data: {} }]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncRemoteError);
    expect(error).toMatchObject({ code: '28000' });
    fake.state.selectResult = { data: null, error: { message: 'JWT expired', code: 'PGRST301' } };
    await expect(backend.remote.pull(0, 10)).rejects.toMatchObject({ code: 'PGRST301' });
  });
});

/* ------------------------------------------------------------------ */
/* auth                                                                */
/* ------------------------------------------------------------------ */

describe('auth', () => {
  it('sends an email one-time code to a normalised address and rejects bad input locally', async () => {
    await backend.auth.signInWithEmailOtp('  Alice@Example.TEST ');
    expect(fake.calls.at(-1)).toEqual({ kind: 'signInWithOtp', args: [{ email: 'alice@example.test', options: { shouldCreateUser: true } }] });
    const before = fake.calls.length;
    await expect(backend.auth.signInWithEmailOtp('not an email')).rejects.toBeInstanceOf(SyncInputError);
    await expect(backend.auth.verifyEmailOtp('alice@example.test', '12ab')).rejects.toBeInstanceOf(SyncInputError);
    expect(fake.calls.length).toBe(before);
  });

  it('verifies the code and returns the account; a wrong code is a remote error', async () => {
    expect(await backend.auth.verifyEmailOtp('alice@example.test', '123 456')).toEqual({ id: ALICE.id, email: ALICE.email });
    expect(fake.calls.at(-1)).toEqual({ kind: 'verifyOtp', args: [{ email: 'alice@example.test', token: '123456', type: 'email' }] });
    await expect(backend.auth.verifyEmailOtp('alice@example.test', '654321')).rejects.toMatchObject({ code: 'otp_expired' });
  });

  it('reports account changes once each, deferred, and ignores token refreshes', async () => {
    vi.useFakeTimers();
    try {
      const seen: Array<string | null> = [];
      const off = backend.auth.onChange((user) => seen.push(user?.id ?? null));
      const session = fake.state.session;
      fake.state.authListener?.('INITIAL_SESSION', session);
      fake.state.authListener?.('TOKEN_REFRESHED', session);
      expect(seen).toEqual([]); // deferred out of the auth callback
      await vi.runAllTimersAsync();
      expect(seen).toEqual([ALICE.id]);
      fake.state.authListener?.('SIGNED_OUT', null);
      await vi.runAllTimersAsync();
      expect(seen).toEqual([ALICE.id, null]);
      off();
      fake.state.authListener?.('SIGNED_IN', session);
      await vi.runAllTimersAsync();
      expect(seen).toEqual([ALICE.id, null]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('signs out of this device only', async () => {
    await backend.auth.signOut();
    expect(fake.calls.at(-1)).toEqual({ kind: 'signOut', args: [{ scope: 'local' }] });
  });

  it('a session whose user id is not a UUID counts as signed out', async () => {
    fake.state.session = { access_token: 'x', user: { id: '../admin' } };
    expect(await backend.auth.getUser()).toBeNull();
  });

  it('deleteAccount removes every media object first, then the rows and the user, then the session', async () => {
    for (let i = 0; i < 230; i += 1) fake.state.objects.set(`${ALICE.id}/blob-${i}`, 10);
    fake.state.objects.set('00000000-0000-4000-8000-0000000000b0/other', 10);
    await backend.auth.deleteAccount();
    const kinds = fake.calls.map((c) => c.kind);
    expect(kinds.filter((k) => k === 'remove')).toHaveLength(3);
    expect(kinds.indexOf('rpc')).toBeGreaterThan(kinds.lastIndexOf('remove'));
    expect(fake.calls.find((c) => c.kind === 'rpc')?.args[0]).toBe('delete_my_account');
    expect(kinds.at(-1)).toBe('signOut');
    expect([...fake.state.objects.keys()]).toEqual(['00000000-0000-4000-8000-0000000000b0/other']);
    // Only paths under the caller's own folder were ever named.
    const removed = fake.calls.filter((c) => c.kind === 'remove').flatMap((c) => c.args[1] as string[]);
    expect(removed.every((p) => p.startsWith(`${ALICE.id}/`))).toBe(true);
  });

  it('deleteAccount stops before deleting the account when media cannot be removed', async () => {
    fake.state.objects.set(`${ALICE.id}/blob-1`, 10);
    fake.state.removeError = { message: 'storage unavailable' };
    await expect(backend.auth.deleteAccount()).rejects.toThrow('storage unavailable');
    expect(fake.calls.some((c) => c.kind === 'rpc')).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* media                                                               */
/* ------------------------------------------------------------------ */

function video(size: number, type = 'video/mp4'): Blob {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = i % 256;
  return new Blob([bytes], { type });
}

describe('media', () => {
  it('uploads to <user id>/<blobKey> in the private bucket with the user token', async () => {
    const progress: number[] = [];
    const result = await backend.media.upload('blob-1', video(5000, 'video/webm;codecs=vp9,opus'), { onProgress: (sent) => progress.push(sent) });
    expect(result).toEqual({ path: `${ALICE.id}/blob-1`, skipped: false });
    const upload = [...server.uploads.values()][0]!;
    expect(upload.metadata).toEqual({ bucketName: MEDIA_BUCKET, objectName: `${ALICE.id}/blob-1`, contentType: 'video/webm', cacheControl: '3600' });
    expect(upload.createHeaders).toMatchObject({ authorization: 'Bearer access-1', apikey: 'anon-public-key', 'x-upsert': 'false' });
    expect(upload.offset).toBe(5000);
    expect(progress.at(-1)).toBe(5000);
    expect(uploadState.map.size).toBe(0); // finished: nothing left to resume
  });

  it('skips the upload when the same file is already in the cloud, and replaces a broken one', async () => {
    fake.state.objects.set(`${ALICE.id}/blob-1`, 5000);
    expect(await backend.media.upload('blob-1', video(5000))).toEqual({ path: `${ALICE.id}/blob-1`, skipped: true });
    expect(server.requests).toHaveLength(0);

    fake.state.objects.set(`${ALICE.id}/blob-1`, 17);
    await backend.media.upload('blob-1', video(5000));
    expect([...server.uploads.values()][0]?.createHeaders['x-upsert']).toBe('true');
  });

  it('resumes an interrupted upload from where the server stopped', async () => {
    const size = TUS_CHUNK_SIZE + 1000;
    const controller = new AbortController();
    const hold = gate();
    server.misbehave = (request) => {
      if (request.method === 'PATCH' && request.uploadOffset === 0) {
        // The first chunk is stored, but the app is closed before the answer arrives.
        setTimeout(() => controller.abort(), 50);
        return { holdUntil: hold.promise };
      }
    };
    await expect(backend.media.upload('blob-big', video(size), { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    hold.open();
    expect(uploadState.map.size).toBe(1); // the upload URL survives for the next attempt

    server.misbehave = null;
    const before = server.requests.length;
    const result = await backend.media.upload('blob-big', video(size));
    expect(result.skipped).toBe(false);
    expect(server.requests.slice(before).map((r) => [r.method, r.uploadOffset, r.bodyBytes])).toEqual([
      ['HEAD', null, 0],
      ['PATCH', TUS_CHUNK_SIZE, 1000],
    ]);
    expect(server.uploads.size).toBe(1);
    expect([...server.uploads.values()][0]?.offset).toBe(size);
    expect(uploadState.map.size).toBe(0);
  });

  it('validates locally before anything is sent', async () => {
    await expect(backend.media.upload('../escape', video(10))).rejects.toBeInstanceOf(SyncInputError);
    await expect(backend.media.upload('a/b', video(10))).rejects.toBeInstanceOf(SyncInputError);
    await expect(backend.media.upload('blob', video(10, 'text/html'))).rejects.toBeInstanceOf(SyncInputError);
    await expect(backend.media.upload('blob', video(0))).rejects.toBeInstanceOf(SyncInputError);
    fake.state.session = null;
    await expect(backend.media.upload('blob', video(10))).rejects.toMatchObject({ code: 'not-signed-in' });
    expect(server.requests).toHaveLength(0);
  });

  it('signs short-lived download URLs for own objects only', async () => {
    expect(await backend.media.signedUrl('blob-1')).toContain(`${ALICE.id}/blob-1`);
    await backend.media.signedUrl('blob-1', 5);
    await backend.media.signedUrl('blob-1', 10 * 24 * 3600);
    const expiries = fake.calls.filter((c) => c.kind === 'createSignedUrl').map((c) => c.args[2]);
    expect(expiries).toEqual([3600, 60, 24 * 3600]);
    await expect(backend.media.signedUrl('..')).rejects.toBeInstanceOf(SyncInputError);
  });

  it('removes one own object', async () => {
    fake.state.objects.set(`${ALICE.id}/blob-1`, 1);
    await backend.media.remove('blob-1');
    expect(fake.calls.at(-1)).toEqual({ kind: 'remove', args: [MEDIA_BUCKET, [`${ALICE.id}/blob-1`]] });
    expect(await backend.media.exists('blob-1')).toBeNull();
  });
});

describe('createSupabaseBackend', () => {
  it('refuses to start without configuration, or with a secret key', async () => {
    const env = { ...process.env };
    try {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      await expect(createSupabaseBackend()).rejects.toMatchObject({ problem: 'missing' });
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.co';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'sb_secret_abc';
      const error = await createSupabaseBackend().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CloudNotConfiguredError);
      expect(error).toMatchObject({ problem: 'secret-key' });
    } finally {
      process.env = env;
    }
  });
});
