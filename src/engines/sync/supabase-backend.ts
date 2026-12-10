import { getMeta, hardDelete, setMeta } from '@/engines/storage/db';
import { CloudNotConfiguredError, inspectCloudConfig, type CloudConfig } from './config';
import { TusError, isAbortError, tusUpload } from './tus';
import {
  SyncRemoteError,
  type RemoteAdapter,
  type RemotePushResult,
  type RemoteRow,
  type RemoteStoreName,
  type SyncUser,
} from './types';
import { SyncInputError, assertBlobKey, isValidUserId, mediaObjectPath, normalizeEmail, normalizeOtp } from './validation';

/**
 * The Supabase side of cloud sync: records (PostgREST + the `push_records` function),
 * email one-time-code auth, and the private `media` bucket.
 *
 * `@supabase/supabase-js` is loaded with a dynamic `import()` inside
 * `createSupabaseBackend` and nowhere else, so it stays out of the main bundle and is
 * only fetched once the user has switched cloud sync on. Only the two public
 * `NEXT_PUBLIC_` values are read; a service-role key has no place in this file.
 *
 * Everything here is exercised against a fake client in tests. None of it has been
 * run against a live Supabase project (see docs/SUPABASE_SETUP.md).
 */

export const MEDIA_BUCKET = 'media';
const RECORD_COLUMNS = 'store,id,updated_at,deleted_at,data,seq';
const DEFAULT_SIGNED_URL_SECONDS = 3600;
const MAX_SIGNED_URL_SECONDS = 24 * 3600;
/** Supabase keeps an unfinished resumable upload for 24 hours. */
const TUS_URL_MAX_AGE_MS = 23 * 3600 * 1000;

/* ------------------------------------------------------------------ */
/* The part of supabase-js this module uses                            */
/* ------------------------------------------------------------------ */

interface ErrorLike {
  message: string;
  code?: string;
}

interface QueryResult {
  data: unknown;
  error: ErrorLike | null;
}

interface SessionLike {
  access_token: string;
  user: { id: string; email?: string | null } | null;
}

interface StorageObjectLike {
  name: string;
  id: string | null;
  metadata: Record<string, unknown> | null;
}

interface RecordsQuery extends PromiseLike<QueryResult> {
  eq(column: string, value: string): RecordsQuery;
  gt(column: string, value: number): RecordsQuery;
  order(column: string, options: { ascending: boolean }): RecordsQuery;
  limit(count: number): RecordsQuery;
  abortSignal(signal: AbortSignal): RecordsQuery;
}

interface RpcQuery extends PromiseLike<QueryResult> {
  abortSignal(signal: AbortSignal): RpcQuery;
}

/**
 * Structural subset of `SupabaseClient`. Narrow on purpose: it documents exactly which
 * calls leave the device, and lets tests stand in a fake without the real library.
 */
export interface SupabaseClientLike {
  from(table: string): { select(columns: string): RecordsQuery };
  rpc(fn: string, args?: Record<string, unknown>): RpcQuery;
  auth: {
    getSession(): Promise<{ data: { session: SessionLike | null }; error: ErrorLike | null }>;
    signInWithOtp(credentials: {
      email: string;
      options?: { shouldCreateUser?: boolean };
    }): Promise<{ error: ErrorLike | null }>;
    verifyOtp(params: {
      email: string;
      token: string;
      type: 'email';
    }): Promise<{ data: { session: SessionLike | null }; error: ErrorLike | null }>;
    signOut(options?: { scope?: 'global' | 'local' | 'others' }): Promise<{ error: ErrorLike | null }>;
    onAuthStateChange(callback: (event: string, session: SessionLike | null) => void): {
      data: { subscription: { unsubscribe(): void } };
    };
  };
  storage: {
    from(bucket: string): {
      list(
        path?: string,
        options?: { limit?: number; offset?: number; search?: string },
      ): Promise<{ data: StorageObjectLike[] | null; error: ErrorLike | null }>;
      remove(paths: string[]): Promise<{ data: unknown[] | null; error: ErrorLike | null }>;
      createSignedUrl(
        path: string,
        expiresIn: number,
      ): Promise<{ data: { signedUrl: string } | null; error: ErrorLike | null }>;
    };
  };
}

/** Small persistent key-value store (IndexedDB `meta` in the app) for resumable upload URLs. */
export interface UploadStateStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface SupabaseBackendDeps {
  /** Tests: a fake client. When given, supabase-js is not imported at all. */
  client?: SupabaseClientLike;
  /** Tests: bypass the environment. */
  config?: CloudConfig;
  fetch?: typeof fetch;
  uploadState?: UploadStateStore;
  now?: () => number;
}

/* ------------------------------------------------------------------ */
/* Public shape                                                        */
/* ------------------------------------------------------------------ */

export interface MediaUploadOptions {
  signal?: AbortSignal;
  onProgress?: (sent: number, total: number) => void;
}

export interface SupabaseBackend {
  remote: RemoteAdapter;
  auth: {
    /** The signed-in account from the locally stored session, or null. */
    getUser(): Promise<SyncUser | null>;
    /** Sends a one-time code to the address (creates the account on first use). */
    signInWithEmailOtp(email: string): Promise<void>;
    /** Completes sign-in with the code from the email. */
    verifyEmailOtp(email: string, token: string): Promise<SyncUser>;
    signOut(): Promise<void>;
    /** Calls back with the account whenever it changes (and once with the current one). */
    onChange(callback: (user: SyncUser | null) => void): () => void;
    /**
     * Deletes everything the account has in the cloud, then the account:
     * media objects through the Storage API first, then `delete_my_account`, then the
     * local session. Data on this device is not touched.
     */
    deleteAccount(): Promise<void>;
  };
  media: {
    /**
     * Uploads one video to `<user id>/<blobKey>`, resumably. Only ever called for a
     * source the user explicitly chose to upload. Skips (no bytes sent) when the object
     * is already there with the same size.
     */
    upload(blobKey: string, blob: Blob, opts?: MediaUploadOptions): Promise<{ path: string; skipped: boolean }>;
    /** Time-limited download URL (default 1 hour, at most 24 hours). */
    signedUrl(blobKey: string, expiresInSec?: number): Promise<string>;
    remove(blobKey: string): Promise<void>;
    /** Size of the stored object, or null when it does not exist. `sizeBytes` is -1 when the server did not report it. */
    exists(blobKey: string): Promise<{ sizeBytes: number } | null>;
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** PostgREST sends bigint as a JSON number; tolerate a digit string too. */
function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return Number.NaN;
}

/**
 * Column names → the engine's row shape. No validation happens here on purpose:
 * the engine treats every pulled row as untrusted and checks it itself, so a
 * malformed row is passed on as-is and gets counted there.
 */
function toRemoteRow(raw: unknown): RemoteRow {
  const row = isPlainObject(raw) ? raw : {};
  const deletedAt = row.deleted_at === null || row.deleted_at === undefined ? null : toNumber(row.deleted_at);
  return {
    store: row.store as RemoteStoreName,
    id: row.id as string,
    updatedAt: toNumber(row.updated_at),
    deletedAt,
    data: row.data,
    seq: toNumber(row.seq),
  };
}

function toPushResult(raw: unknown): RemotePushResult | null {
  if (!isPlainObject(raw) || typeof raw.store !== 'string' || typeof raw.id !== 'string') return null;
  const seq = raw.seq === null || raw.seq === undefined ? null : toNumber(raw.seq);
  return { store: raw.store, id: raw.id, accepted: raw.accepted === true, seq: seq !== null && Number.isFinite(seq) ? seq : null };
}

function remoteError(error: ErrorLike, fallback: string): SyncRemoteError {
  return new SyncRemoteError(error.message || fallback, typeof error.code === 'string' ? error.code : null);
}

function toUser(session: SessionLike | null): SyncUser | null {
  const user = session?.user;
  if (!user || !isValidUserId(user.id)) return null;
  return { id: user.id, email: typeof user.email === 'string' ? user.email : null };
}

/** `video/webm;codecs=vp9,opus` → `video/webm`. The bucket only takes video/*. */
function videoContentType(blob: Blob): string {
  const type = (blob.type.split(';')[0] ?? '').trim().toLowerCase();
  if (!/^video\/[a-z0-9.+-]+$/.test(type)) throw new SyncInputError('Only video files can be uploaded.');
  return type;
}

const defaultUploadState: UploadStateStore = {
  get: (key) => getMeta<unknown>(key),
  set: (key, value) => setMeta(key, value),
  delete: (key) => hardDelete('meta', [key]),
};

/* ------------------------------------------------------------------ */
/* Factory                                                             */
/* ------------------------------------------------------------------ */

/**
 * Builds the Supabase backend. Rejects with `CloudNotConfiguredError` — before
 * anything is imported or requested — when the two env vars are missing or wrong.
 * Call it only after the user enabled cloud sync.
 */
export async function createSupabaseBackend(deps: SupabaseBackendDeps = {}): Promise<SupabaseBackend> {
  let config = deps.config;
  if (!config) {
    const inspected = inspectCloudConfig();
    if (!inspected.config) throw new CloudNotConfiguredError(inspected.problem ?? 'missing');
    config = inspected.config;
  }

  let client = deps.client;
  if (!client) {
    // The only place supabase-js is loaded: its own chunk, fetched on demand.
    const { createClient } = await import('@supabase/supabase-js');
    client = createClient(config.url, config.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    }) as unknown as SupabaseClientLike;
  }

  return buildBackend(client, config, deps);
}

function buildBackend(client: SupabaseClientLike, config: CloudConfig, deps: SupabaseBackendDeps): SupabaseBackend {
  const uploadState = deps.uploadState ?? defaultUploadState;
  const now = deps.now ?? Date.now;
  const bucket = () => client.storage.from(MEDIA_BUCKET);

  const currentSession = async (): Promise<SessionLike | null> => {
    const { data, error } = await client.auth.getSession();
    if (error) throw remoteError(error, 'Could not read the session.');
    return data.session;
  };

  const requireUser = async (): Promise<SyncUser> => {
    const user = toUser(await currentSession());
    if (!user) throw new SyncRemoteError('Not signed in.', 'not-signed-in');
    return user;
  };

  /* ---- records ---- */

  const remote: RemoteAdapter = {
    async pull(cursor, limit, scope) {
      let query = client.from('records').select(RECORD_COLUMNS).gt('seq', cursor);
      // RLS already limits rows to the session's user. The explicit filter makes a
      // session that changed hands mid-sync return nothing instead of someone else's rows.
      if (scope) query = query.eq('user_id', scope.userId);
      query = query.order('seq', { ascending: true }).limit(limit);
      if (scope?.signal) query = query.abortSignal(scope.signal);
      const { data, error } = await query;
      if (error) throw remoteError(error, 'Pull failed.');
      if (!Array.isArray(data)) throw new SyncRemoteError('Pull returned no row list.');
      return data.map(toRemoteRow);
    },

    async push(rows, scope) {
      if (rows.length === 0) return [];
      const args: Record<string, unknown> = {
        rows: rows.map((row) => ({
          store: row.store,
          id: row.id,
          updated_at: row.updatedAt,
          deleted_at: row.deletedAt,
          data: row.data,
        })),
      };
      // The function raises when the JWT is not this user's (see RemoteScope).
      if (scope) args.expected_user = scope.userId;
      let call = client.rpc('push_records', args);
      if (scope?.signal) call = call.abortSignal(scope.signal);
      const { data, error } = await call;
      if (error) throw remoteError(error, 'Push failed.');
      if (!Array.isArray(data)) throw new SyncRemoteError('Push returned no result list.');
      const results: RemotePushResult[] = [];
      for (const raw of data) {
        const result = toPushResult(raw);
        if (result) results.push(result);
      }
      return results;
    },
  };

  /* ---- auth ---- */

  const auth: SupabaseBackend['auth'] = {
    async getUser() {
      return toUser(await currentSession());
    },

    async signInWithEmailOtp(email) {
      const address = normalizeEmail(email);
      if (!address) throw new SyncInputError('Enter a valid email address.');
      const { error } = await client.auth.signInWithOtp({ email: address, options: { shouldCreateUser: true } });
      if (error) throw remoteError(error, 'Could not send the sign-in code.');
    },

    async verifyEmailOtp(email, token) {
      const address = normalizeEmail(email);
      const code = normalizeOtp(token);
      if (!address) throw new SyncInputError('Enter a valid email address.');
      if (!code) throw new SyncInputError('Enter the code from the email.');
      const { data, error } = await client.auth.verifyOtp({ email: address, token: code, type: 'email' });
      if (error) throw remoteError(error, 'The code is wrong or has expired.');
      const user = toUser(data.session);
      if (!user) throw new SyncRemoteError('Sign-in did not return a session.');
      return user;
    },

    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw remoteError(error, 'Could not sign out.');
    },

    onChange(callback) {
      let last: string | null | undefined;
      let active = true;
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        const user = toUser(session);
        const id = user?.id ?? null;
        // Token refreshes fire the same event; only an actual change of account is news.
        if (id === last) return;
        last = id;
        // Deferred: supabase-js holds a lock while it runs this callback, and whatever
        // the listener does next (a sync) calls back into the client.
        setTimeout(() => {
          if (active) callback(user);
        }, 0);
      });
      return () => {
        active = false;
        data.subscription.unsubscribe();
      };
    },

    async deleteAccount() {
      const user = await requireUser();
      // 1. Media, through the Storage API so the files themselves are removed.
      let previous = '';
      for (let page = 0; page < 10_000; page += 1) {
        const { data, error } = await bucket().list(user.id, { limit: 100, offset: 0 });
        if (error) throw remoteError(error, 'Could not list cloud media.');
        const paths = (data ?? []).filter((entry) => entry.id !== null).map((entry) => `${user.id}/${entry.name}`);
        if (paths.length === 0) break;
        const signature = paths.join('\n');
        if (signature === previous) throw new SyncRemoteError('Cloud media could not be removed.');
        previous = signature;
        const removed = await bucket().remove(paths);
        if (removed.error) throw remoteError(removed.error, 'Could not remove cloud media.');
      }
      // 2. Rows and the auth user. The function refuses while any media object is left.
      const { error } = await client.rpc('delete_my_account');
      if (error) throw remoteError(error, 'Could not delete the account.');
      // 3. The local session. The account is gone, so the server call may fail: ignore that.
      try {
        await client.auth.signOut({ scope: 'local' });
      } catch {
        /* nothing left to sign out of */
      }
    },
  };

  /* ---- media ---- */

  const exists = async (blobKey: string): Promise<{ sizeBytes: number } | null> => {
    const user = await requireUser();
    assertBlobKey(blobKey);
    // A listing answers "not there" with an empty array rather than an error to interpret.
    const { data, error } = await bucket().list(user.id, { limit: 100, offset: 0, search: blobKey });
    if (error) throw remoteError(error, 'Could not look up cloud media.');
    const hit = (data ?? []).find((entry) => entry.name === blobKey && entry.id !== null);
    if (!hit) return null;
    const size = hit.metadata?.size;
    return { sizeBytes: typeof size === 'number' && Number.isFinite(size) ? size : -1 };
  };

  const media: SupabaseBackend['media'] = {
    exists,

    async upload(blobKey, blob, opts = {}) {
      const user = await requireUser();
      const path = mediaObjectPath(user.id, blobKey);
      if (blob.size <= 0) throw new SyncInputError('The file is empty.');
      const contentType = videoContentType(blob);
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      // Duplicate guard: same path + same size = already uploaded.
      const existing = await exists(blobKey);
      if (existing && existing.sizeBytes === blob.size) {
        opts.onProgress?.(blob.size, blob.size);
        return { path, skipped: true };
      }

      const stateKey = `sync:tus:${user.id}:${blobKey}:${blob.size}`;
      const saved = await uploadState.get(stateKey).catch(() => undefined);
      const resumeUrl =
        isPlainObject(saved) &&
        typeof saved.url === 'string' &&
        typeof saved.savedAt === 'number' &&
        now() - saved.savedAt < TUS_URL_MAX_AGE_MS
          ? saved.url
          : null;

      try {
        await tusUpload({
          endpoint: `${config.url}/storage/v1/upload/resumable`,
          blob,
          metadata: { bucketName: MEDIA_BUCKET, objectName: path, contentType, cacheControl: '3600' },
          // Replace only an object that is there with the wrong size (a broken earlier upload).
          createHeaders: { 'x-upsert': existing ? 'true' : 'false' },
          headers: async () => {
            const session = await currentSession();
            if (!session || toUser(session)?.id !== user.id) throw new SyncRemoteError('Not signed in.', 'not-signed-in');
            return { Authorization: `Bearer ${session.access_token}`, apikey: config.anonKey };
          },
          resumeUrl,
          onUploadUrl: (url) =>
            url ? uploadState.set(stateKey, { url, savedAt: now() }) : uploadState.delete(stateKey),
          onProgress: opts.onProgress,
          signal: opts.signal,
          fetch: deps.fetch,
        });
      } catch (error) {
        if (isAbortError(error)) throw error;
        if (error instanceof TusError && error.phase === 'create' && error.status === 409) {
          // Another tab or device finished the very same object while we were starting.
          const again = await exists(blobKey);
          if (again && again.sizeBytes === blob.size) return { path, skipped: true };
        }
        throw error;
      }
      return { path, skipped: false };
    },

    async signedUrl(blobKey, expiresInSec = DEFAULT_SIGNED_URL_SECONDS) {
      const user = await requireUser();
      const path = mediaObjectPath(user.id, blobKey);
      const seconds = Number.isFinite(expiresInSec)
        ? Math.min(MAX_SIGNED_URL_SECONDS, Math.max(60, Math.floor(expiresInSec)))
        : DEFAULT_SIGNED_URL_SECONDS;
      const { data, error } = await bucket().createSignedUrl(path, seconds);
      if (error) throw remoteError(error, 'Could not create a download link.');
      if (!data || typeof data.signedUrl !== 'string') throw new SyncRemoteError('No download link was returned.');
      return data.signedUrl;
    },

    async remove(blobKey) {
      const user = await requireUser();
      const path = mediaObjectPath(user.id, blobKey);
      const { error } = await bucket().remove([path]);
      if (error) throw remoteError(error, 'Could not remove the cloud copy.');
    },
  };

  return { remote, auth, media };
}
