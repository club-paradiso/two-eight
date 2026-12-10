/**
 * In-memory stand-ins for the two sides of sync, used by the sync tests only.
 *
 *   FakeCloud   — what supabase/migrations/0001_two_eight.sql implements: one row per
 *                 (user, store, id), a global `seq` re-assigned on every accepted write,
 *                 last-writer-wins via `remoteAccepts` (the same function the engine's
 *                 documentation pins to the SQL), per-user isolation, the 500-row limit
 *                 and the `expected_user` check of push_records.
 *   MemoryDevice — a LocalAdapter over Maps with IndexedDB-like semantics (values are
 *                 copied in and out, `mergeMany` is all-or-nothing).
 *
 * Nothing here is imported by the app.
 */

import { DEFAULT_SETTINGS, SYNCED_STORE_NAMES, type Settings, type SyncedRecord, type SyncedStoreName, type SyncedStores } from '@/lib/types';
import { remoteAccepts } from '../conflict';
import {
  SyncRemoteError,
  type LocalAdapter,
  type LocalBlobLocation,
  type RemoteAdapter,
  type RemotePushResult,
  type RemotePushRow,
  type RemoteRow,
  type RemoteScope,
} from '../types';

const clone = <T>(value: T): T => (value === undefined ? value : (structuredClone(value) as T));

const STORES = new Set<string>([...SYNCED_STORE_NAMES, 'settings']);
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function abortError(): Error {
  return new DOMException('Aborted', 'AbortError');
}

/* ------------------------------------------------------------------ */
/* Cloud                                                               */
/* ------------------------------------------------------------------ */

export type CloudOp = 'pull' | 'push';

interface StoredRow extends RemoteRow {
  userId: string;
}

export class FakeCloud {
  private seq = 0;
  private readonly rows = new Map<string, StoredRow>();
  /** Every call that reached the cloud, in order. */
  readonly calls: Array<{ op: CloudOp; userId: string; size: number }> = [];
  /** Called before every request; throw to simulate a failure, return a promise to delay. */
  beforeCall: ((op: CloudOp, scope: RemoteScope | undefined) => void | Promise<void>) | null = null;

  /** One device's connection, signed in as `userId` (the session can be changed later). */
  connect(userId: string): FakeConnection {
    return new FakeConnection(this, userId);
  }

  get headSeq(): number {
    return this.seq;
  }

  /** Rows of one user, ordered by seq. */
  rowsOf(userId: string): RemoteRow[] {
    return [...this.rows.values()]
      .filter((row) => row.userId === userId)
      .sort((a, b) => a.seq - b.seq)
      .map(({ userId: _u, ...row }) => clone(row));
  }

  row(userId: string, store: string, id: string): RemoteRow | undefined {
    const stored = this.rows.get(`${userId}\u0000${store}\u0000${id}`);
    if (!stored) return undefined;
    const { userId: _u, ...row } = stored;
    return clone(row);
  }

  /** Writes a row as a hostile / broken server would, bypassing every check. */
  injectRaw(userId: string, raw: Record<string, unknown>): void {
    this.seq += 1;
    const key = `${userId}\u0000${String(raw.store)}\u0000${String(raw.id)}\u0000raw${this.seq}`;
    this.rows.set(key, { ...(raw as unknown as RemoteRow), userId, seq: this.seq });
  }

  /** @internal */
  async call<T>(op: CloudOp, sessionUser: string | null, scope: RemoteScope | undefined, size: number, run: () => T): Promise<T> {
    if (scope?.signal?.aborted) throw abortError();
    this.calls.push({ op, userId: sessionUser ?? '', size });
    if (this.beforeCall) {
      const pending = this.beforeCall(op, scope);
      if (pending) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(abortError());
          scope?.signal?.addEventListener('abort', onAbort, { once: true });
          pending.then(resolve, reject).finally(() => scope?.signal?.removeEventListener('abort', onAbort));
        });
      }
    }
    if (scope?.signal?.aborted) throw abortError();
    return run();
  }

  /** @internal */
  pullFor(userId: string, cursor: number, limit: number): RemoteRow[] {
    return [...this.rows.values()]
      .filter((row) => row.userId === userId && row.seq > cursor)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
      .map(({ userId: _u, ...row }) => clone(row));
  }

  /** @internal — push_records, statement by statement. All-or-nothing like the SQL function. */
  pushFor(userId: string, rows: RemotePushRow[]): RemotePushResult[] {
    if (rows.length > 500) throw new SyncRemoteError('push_records: at most 500 rows per call', '22023');
    for (const row of rows) {
      if (!STORES.has(row.store)) throw new SyncRemoteError('records_store_check', '23514');
      if (!ID.test(row.id)) throw new SyncRemoteError('records_id_check', '23514');
      if (typeof row.data !== 'object' || row.data === null || Array.isArray(row.data)) {
        throw new SyncRemoteError('records_data_object_check', '23514');
      }
      if (row.updatedAt < 0 || (row.deletedAt !== null && row.deletedAt < 0)) {
        throw new SyncRemoteError('records_time_check', '23514');
      }
    }
    const results: RemotePushResult[] = [];
    for (const row of rows) {
      const key = `${userId}\u0000${row.store}\u0000${row.id}`;
      const stored = this.rows.get(key);
      if (remoteAccepts(stored, row)) {
        this.seq += 1;
        this.rows.set(key, { ...clone(row), seq: this.seq, userId });
        results.push({ store: row.store, id: row.id, accepted: true, seq: this.seq });
      } else {
        results.push({ store: row.store, id: row.id, accepted: false, seq: stored?.seq ?? null });
      }
    }
    return results;
  }
}

export class FakeConnection implements RemoteAdapter {
  constructor(
    private readonly cloud: FakeCloud,
    /** The account the "JWT" belongs to; null = signed out. */
    public session: string | null,
  ) {}

  pull(cursor: number, limit: number, scope?: RemoteScope): Promise<RemoteRow[]> {
    return this.cloud.call('pull', this.session, scope, limit, () => {
      if (!this.session) throw new SyncRemoteError('JWT required', '42501');
      // RLS limits rows to the session's user; the client's user_id filter to the expected one.
      if (scope && scope.userId !== this.session) return [];
      return this.cloud.pullFor(this.session, cursor, limit);
    });
  }

  push(rows: RemotePushRow[], scope?: RemoteScope): Promise<RemotePushResult[]> {
    return this.cloud.call('push', this.session, scope, rows.length, () => {
      if (!this.session) throw new SyncRemoteError('push_records: not authenticated', '28000');
      if (scope && scope.userId !== this.session) {
        throw new SyncRemoteError('push_records: the session belongs to a different user', '28000');
      }
      return this.cloud.pushFor(this.session, clone(rows));
    });
  }
}

/* ------------------------------------------------------------------ */
/* Device                                                              */
/* ------------------------------------------------------------------ */

export class MemoryDevice implements LocalAdapter {
  private readonly data = new Map<SyncedStoreName, Map<string, SyncedRecord>>();
  readonly meta = new Map<string, unknown>();
  settings: Settings = clone(DEFAULT_SETTINGS);
  readonly blobs = new Map<string, LocalBlobLocation>();
  private readonly listeners = new Set<(stores: readonly string[]) => void>();
  /** Records written by `mergeMany` (i.e. by sync), for idempotency checks. */
  syncWrites = 0;
  applySettingsCalls = 0;
  /** Throw from the next `mergeMany` (simulates a failed local transaction). */
  failNextMerge = false;

  constructor() {
    for (const store of SYNCED_STORE_NAMES) this.data.set(store, new Map());
  }

  private storeMap(store: SyncedStoreName): Map<string, SyncedRecord> {
    const map = this.data.get(store);
    if (!map) throw new Error(`unknown store ${store}`);
    return map;
  }

  /* ---- what the app does ---- */

  /** A user edit: stored as given (the caller picks `updatedAt`, so tests control the clock). */
  put<S extends SyncedStoreName>(store: S, record: SyncedStores[S]): void {
    this.storeMap(store).set(record.id, clone(record));
    this.emit([store]);
  }

  /** Same shape as db.ts `softDelete`. */
  softDelete(store: SyncedStoreName, id: string, at: number): void {
    const current = this.storeMap(store).get(id) as (SyncedRecord & Record<string, unknown>) | undefined;
    if (!current) return;
    const tombstone: Record<string, unknown> = { id, createdAt: current.createdAt, updatedAt: at, deletedAt: at };
    if (typeof current.projectId === 'string') tombstone.projectId = current.projectId;
    if (typeof current.sourceId === 'string') tombstone.sourceId = current.sourceId;
    this.storeMap(store).set(id, tombstone as unknown as SyncedRecord);
    this.emit([store]);
  }

  editSettings(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...clone(patch) };
    this.emit(['settings']);
  }

  record<S extends SyncedStoreName>(store: S, id: string): SyncedStores[S] | undefined {
    return clone(this.storeMap(store).get(id)) as SyncedStores[S] | undefined;
  }

  all<S extends SyncedStoreName>(store: S): SyncedStores[S][] {
    return [...this.storeMap(store).values()].map((r) => clone(r)) as SyncedStores[S][];
  }

  /** Every store, for "nothing changed" comparisons. */
  snapshot(): string {
    const out: Record<string, unknown> = { settings: this.settings };
    for (const store of SYNCED_STORE_NAMES) {
      out[store] = [...this.storeMap(store).values()].sort((a, b) => a.id.localeCompare(b.id));
    }
    return JSON.stringify(out);
  }

  private emit(stores: readonly string[]): void {
    for (const listener of Array.from(this.listeners)) listener(stores);
  }

  /* ---- LocalAdapter ---- */

  async listAll<S extends SyncedStoreName>(store: S): Promise<SyncedStores[S][]> {
    return this.all(store);
  }

  async get<S extends SyncedStoreName>(store: S, id: string): Promise<SyncedStores[S] | undefined> {
    return this.record(store, id);
  }

  async mergeMany<S extends SyncedStoreName>(
    store: S,
    ids: readonly string[],
    merge: (id: string, local: SyncedStores[S] | undefined) => SyncedStores[S] | null,
  ): Promise<number> {
    if (this.failNextMerge) {
      this.failNextMerge = false;
      throw new Error('local transaction failed');
    }
    const map = this.storeMap(store);
    const writes: SyncedRecord[] = [];
    for (const id of ids) {
      const next = merge(id, clone(map.get(id)) as SyncedStores[S] | undefined);
      if (next) writes.push(clone(next));
    }
    for (const record of writes) map.set(record.id, record);
    this.syncWrites += writes.length;
    if (writes.length > 0) this.emit([store]);
    return writes.length;
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return clone(this.meta.get(key)) as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    this.meta.set(key, clone(value));
    this.emit(['meta']);
  }

  async deleteMeta(keys: readonly string[]): Promise<void> {
    for (const key of keys) this.meta.delete(key);
  }

  getSettings(): Settings {
    return clone(this.settings);
  }

  applySettings(settings: Settings): void {
    this.applySettingsCalls += 1;
    this.settings = clone(settings);
    this.emit(['settings']);
  }

  async hasLocalBlob(blobKey: string): Promise<LocalBlobLocation | null> {
    return this.blobs.get(blobKey) ?? null;
  }

  subscribe(listener: (stores: readonly string[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** A promise plus its resolvers. */
export function gate(): { promise: Promise<void>; open: () => void; fail: (error: unknown) => void } {
  let open!: () => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}
