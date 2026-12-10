import { sanitizeSettings } from '@/engines/storage/backup';
import { validateRecord } from '@/engines/storage/validate';
import {
  SYNCED_STORE_NAMES,
  type Settings,
  type SourceRecord,
  type SyncedRecord,
  type SyncedStoreName,
  type SyncedStores,
} from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { isCloudConfigured } from './config';
import { resolveConflict } from './conflict';
import {
  MAX_REMOTE_ROW_BYTES,
  estimateJsonbBytes,
  mergePulledRecord,
  mergePulledSettings,
  stableStringify,
  toRemotePayload,
  toRemoteSettings,
  type MergeContext,
} from './payload';
import {
  SETTINGS_ROW_ID,
  SyncRemoteError,
  type LocalAdapter,
  type LocalBlobLocation,
  type RemoteAdapter,
  type RemotePushRow,
  type RemoteScope,
  type SyncReport,
  type SyncState,
  type SyncUser,
} from './types';

/**
 * The sync engine: pull, then push, in batches, never in the way of the UI.
 *
 * ── Protocol ────────────────────────────────────────────────────────────────
 * Pull   rows with `seq > cursor` in pages. Each page is validated (it crosses a
 *        trust boundary), resolved against the local copy with `resolveConflict`
 *        and written in one local transaction per store. Only then does the
 *        cursor move, so a crash re-pulls a page instead of skipping it.
 * Push   every local record whose version differs from what the remote is known
 *        to hold. The remote decides (same last-writer-wins rule) and answers per
 *        row. A failed push changes nothing here, so the same rows go out again
 *        next time — a local change cannot be lost by a failed upload.
 *
 * ── What is "pending" ───────────────────────────────────────────────────────
 * No dirty flag is stored on records (that would need a schema change). Instead
 * meta `sync:pushed:<user>` maps `store:id` → the version the remote accepted or
 * is known to already have beaten. A record is pending when its current version
 * differs. A "version" is `updatedAt`, negated for tombstones, so a delete made in
 * the same millisecond as the synced edit still counts as a change. A per-store
 * high-water mark would break as soon as two devices' clocks disagree; this does not.
 *
 * ── Accounts and ownership ──────────────────────────────────────────────────
 * Cursor, pushed-map and held-set live under the user id. Whenever the engine meets
 * an account that is not the one last linked on this device (first sign-in, or a
 * different account), it starts that account from scratch and puts every record that
 * is ALREADY on the device into a held-set. Held records are not uploaded: they may
 * belong to whoever used the device before. A record leaves the held-set when the
 * account turns out to have it too (it shows up in a pull), or when the user confirms
 * with `adoptLocalData()` / the `adoptLocalData: true` option. Until then the engine
 * reports the number as `heldBack`. Signing out keeps all local data and forgets the
 * cursors. Settings are preferences, not user content, and are never held.
 *
 * ── Stopping ────────────────────────────────────────────────────────────────
 * `stop()`, an account change or switching sync off interrupts a run before its next
 * request; the request in flight is cancelled through `RemoteScope.signal`. The report
 * says `aborted` and nothing is retried. Every page and batch that completed is
 * recorded, so the next run continues where this one stopped.
 */

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

export interface EventTargetLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface SyncEngineOptions {
  /** Signed-in account at construction time. Later changes go through `setUser`. */
  user?: SyncUser | null;
  /**
   * False → status `disabled`, and neither adapter is touched.
   * Default: `isCloudConfigured()`. The app passes
   * `() => isCloudConfigured() && settings.cloudSyncEnabled`.
   */
  isEnabled?: () => boolean;
  /** Default: `navigator.onLine`. */
  isOnline?: () => boolean;
  /**
   * True = the user has already confirmed that whatever is on this device may be
   * uploaded to the account that signs in. Default false: such records are held back
   * and reported until `adoptLocalData()` is called.
   */
  adoptLocalData?: boolean;
  /** Quiet period after a local change before syncing. Default 2000 ms. */
  debounceMs?: number;
  /** While started and visible, pull at least this often. 0 = never. Default 5 min. */
  pollIntervalMs?: number;
  /** Rows per pull request. Default 200. */
  pullLimit?: number;
  /** Rows per push request (the server refuses more than 500). Default 100. */
  pushBatchSize?: number;
  /** First retry delay after a failed sync; doubles up to `retryMaxMs`. Defaults 5 s / 5 min. */
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Source of `online` / `offline` events. Default: `window` when there is one. */
  events?: EventTargetLike | null;
  /**
   * Runs one sync exclusively across tabs. Default: the Web Locks API when available,
   * so two tabs of the app take turns instead of pushing the same rows twice.
   */
  runExclusive?: <T>(task: () => Promise<T>) => Promise<T>;
  now?: () => number;
  /** 0..1, for retry jitter. */
  random?: () => number;
}

/* ------------------------------------------------------------------ */
/* Constants + small helpers                                           */
/* ------------------------------------------------------------------ */

export const SYNC_META = {
  /** `{ id }` of the account last linked on this device. */
  user: 'sync:user',
  cursor: (userId: string) => `sync:cursor:${userId}`,
  pushed: (userId: string) => `sync:pushed:${userId}`,
  held: (userId: string) => `sync:held:${userId}`,
} as const;

const SETTINGS_KEY = `settings:${SETTINGS_ROW_ID}`;
const MAX_PULL_PAGES = 10_000;
const MAX_PUSH_BATCH_BYTES = 1_500_000;
const SERVER_PUSH_LIMIT = 500;
const WEB_LOCK_NAME = 'two-eight-sync';

const recordKey = (store: string, id: string): string => `${store}:${id}`;

/** `updatedAt`, negated (and shifted off zero) for tombstones. See "What is pending". */
const versionOf = (record: { updatedAt: number; deletedAt?: number | null }): number =>
  record.deletedAt != null ? -(record.updatedAt + 1) : record.updatedAt;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSyncedStoreName = (value: string): value is SyncedStoreName =>
  (SYNCED_STORE_NAMES as readonly string[]).includes(value);

function emptyReport(): SyncReport {
  return {
    pulled: 0,
    pushed: 0,
    rejectedByRemote: 0,
    invalidDropped: 0,
    conflictsKeptLocal: 0,
    heldBack: 0,
    unsyncable: 0,
    skipped: null,
    aborted: false,
    error: null,
  };
}

interface PlainRow {
  store: string;
  id: string;
  updatedAt: number;
  deletedAt: number | null;
  data: unknown;
  seq: number;
}

/** Shape check for one pulled row. Nothing about a row is trusted before this. */
function readRow(raw: unknown): PlainRow | null {
  if (!isPlainObject(raw)) return null;
  const { store, id, updatedAt, deletedAt, data, seq } = raw;
  if (typeof store !== 'string' || typeof id !== 'string') return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
  if (deletedAt !== null && deletedAt !== undefined && (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt))) {
    return null;
  }
  return { store, id, updatedAt, deletedAt: deletedAt ?? null, data, seq };
}

/**
 * Full validation of a record row: the payload must be a valid record of that store
 * AND agree with the columns the server used to order and resolve it.
 */
function parseRecordRow<S extends SyncedStoreName>(store: S, row: PlainRow): SyncedStores[S] | null {
  const result = validateRecord(store, row.data);
  if (!result.ok) return null;
  const value = result.value;
  if (value.id !== row.id) return null;
  if (value.updatedAt !== row.updatedAt) return null;
  if ((value.deletedAt ?? null) !== row.deletedAt) return null;
  return value;
}

interface PendingRow {
  row: RemotePushRow;
  bytes: number;
}

/** The row to upload for a local record, or null when it must not / cannot be uploaded. */
function toPushRow<S extends SyncedStoreName>(store: S, record: SyncedStores[S]): PendingRow | null {
  // Push only what another device would accept on pull; unknown extras are dropped here.
  const checked = validateRecord(store, toRemotePayload(store, record));
  if (!checked.ok) return null;
  const value = checked.value;
  if (value.id !== record.id || value.updatedAt !== record.updatedAt) return null;
  const bytes = estimateJsonbBytes(value);
  if (bytes > MAX_REMOTE_ROW_BYTES) return null;
  return {
    row: { store, id: record.id, updatedAt: record.updatedAt, deletedAt: record.deletedAt ?? null, data: value },
    bytes,
  };
}

function* batches(rows: readonly PendingRow[], maxRows: number, maxBytes: number): Generator<RemotePushRow[]> {
  let batch: RemotePushRow[] = [];
  let bytes = 0;
  for (const entry of rows) {
    if (batch.length > 0 && (batch.length >= maxRows || bytes + entry.bytes > maxBytes)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(entry.row);
    bytes += entry.bytes;
  }
  if (batch.length > 0) yield batch;
}

function defaultIsOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function defaultEvents(): EventTargetLike | null {
  return typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : null;
}

function defaultRunExclusive<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? (navigator as Partial<Navigator>).locks : undefined;
  if (!locks || typeof locks.request !== 'function') return task();
  return locks.request(WEB_LOCK_NAME, () => task()) as Promise<T>;
}

function pageIsVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

/** Per-account sync state, loaded from meta at the start of every run. */
interface Link {
  userId: string;
  cursor: number;
  pushed: Record<string, number>;
  held: Set<string>;
  pushedDirty: boolean;
  heldDirty: boolean;
  /** The running sync's abort signal. */
  signal?: AbortSignal;
}

type Outcome =
  | { id: string; kind: 'written'; remoteVersion: number }
  | { id: string; kind: 'same'; remoteVersion: number }
  | { id: string; kind: 'kept'; remoteVersion: number; localVersion: number }
  | { id: string; kind: 'ignored' };

export type SyncInterruption = 'stopped' | 'account-changed' | 'disabled';

/** A run that was stopped on purpose. Never retried, never reported as a failure. */
export class SyncInterruptedError extends Error {
  constructor(public readonly reason: SyncInterruption) {
    super(
      reason === 'stopped'
        ? 'Sync was stopped.'
        : reason === 'account-changed'
          ? 'Sync stopped: the signed-in account changed.'
          : 'Sync stopped: cloud sync was switched off.',
    );
    this.name = 'SyncInterruptedError';
  }
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export class SyncEngine {
  private readonly isEnabled: () => boolean;
  private readonly isOnline: () => boolean;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly pullLimit: number;
  private readonly pushBatchSize: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly events: EventTargetLike | null;
  private readonly runExclusive: <T>(task: () => Promise<T>) => Promise<T>;
  private readonly adoptAll: boolean;

  private user: SyncUser | null;
  private state: SyncState;
  private readonly listeners = new Set<(state: SyncState) => void>();

  private queue: Promise<void> = Promise.resolve();
  private inFlight: Promise<SyncReport> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private teardown: Array<() => void> = [];

  /** Consecutive failed runs; drives the retry backoff. */
  private failures = 0;
  /** Automatic runs wait until this time (retry backoff). Manual `syncNow` ignores it. */
  private notBefore = 0;
  /** > 0 while the engine itself writes locally, so those writes do not look like user edits. */
  private applying = 0;
  private changedWhileSyncing = false;
  /** Aborted by `stop()` and by an account change; handed to the remote with every request. */
  private runController: AbortController | null = null;

  constructor(
    private readonly local: LocalAdapter,
    private readonly remote: RemoteAdapter,
    opts: SyncEngineOptions = {},
  ) {
    this.isEnabled = opts.isEnabled ?? isCloudConfigured;
    this.isOnline = opts.isOnline ?? defaultIsOnline;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.debounceMs = Math.max(0, opts.debounceMs ?? 2000);
    this.pollIntervalMs = Math.max(0, opts.pollIntervalMs ?? 5 * 60_000);
    this.pullLimit = Math.max(1, Math.floor(opts.pullLimit ?? 200));
    this.pushBatchSize = Math.min(SERVER_PUSH_LIMIT, Math.max(1, Math.floor(opts.pushBatchSize ?? 100)));
    this.retryBaseMs = Math.max(0, opts.retryBaseMs ?? 5000);
    this.retryMaxMs = Math.max(this.retryBaseMs, opts.retryMaxMs ?? 5 * 60_000);
    this.events = opts.events === undefined ? defaultEvents() : opts.events;
    this.runExclusive = opts.runExclusive ?? defaultRunExclusive;
    this.adoptAll = opts.adoptLocalData === true;
    this.user = opts.user ?? null;
    this.state = {
      status: 'idle',
      lastSyncedAt: null,
      lastError: null,
      pendingPush: 0,
      heldBack: 0,
      user: this.user,
      lastReport: null,
    };
    this.state = { ...this.state, status: this.restingStatus() };
  }

  /* ---------------- observable state ---------------- */

  /** Stable snapshot: the same object until something changes (works with useSyncExternalStore). */
  getState = (): SyncState => this.state;

  subscribe = (listener: (state: SyncState) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private patch(next: Partial<SyncState>): void {
    let changed = false;
    for (const key of Object.keys(next) as Array<keyof SyncState>) {
      if (this.state[key] !== next[key]) changed = true;
    }
    if (!changed) return;
    this.state = { ...this.state, ...next };
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(this.state);
      } catch {
        /* a broken subscriber must not break syncing */
      }
    }
  }

  /** The status when no sync is running and nothing has failed. */
  private restingStatus(): SyncState['status'] {
    if (!this.isEnabled()) return 'disabled';
    if (!this.user) return 'signed-out';
    if (!this.isOnline()) return 'offline';
    return 'idle';
  }

  /* ---------------- account ---------------- */

  /**
   * Tell the engine who is signed in (wire it to the auth backend's `onChange`).
   * `null` = signed out: local data stays, this account's cursors are forgotten.
   */
  setUser(user: SyncUser | null): void {
    const previous = this.user;
    this.user = user;
    if ((previous?.id ?? null) === (user?.id ?? null)) {
      this.patch({ user });
      return;
    }
    this.failures = 0;
    this.notBefore = 0;
    // Whatever runs for the previous account must not send another request.
    this.runController?.abort();
    this.patch({
      user,
      status: this.restingStatus(),
      lastError: null,
      lastSyncedAt: null,
      pendingPush: 0,
      heldBack: 0,
    });
    if (previous && !user) {
      this.clearTimer();
      void this.enqueue(() => this.forgetLink(previous.id));
    }
    if (user && this.started) this.schedule(0);
  }

  /**
   * The user confirmed: records that were on this device before this account was
   * linked may be uploaded to it. Releases them and syncs.
   */
  adoptLocalData(): Promise<SyncReport> {
    const runBefore = this.inFlight;
    const release = this.enqueue(async () => {
      const user = this.user;
      if (!user || !this.isEnabled()) return;
      const link = await this.loadLink(user);
      if (link.held.size > 0) {
        link.held.clear();
        link.heldDirty = true;
        await this.saveLink(link, false);
      }
      this.patch({ heldBack: 0 });
    });
    const next = async (): Promise<SyncReport> => {
      // A run that started before the release may still be winding down: do not
      // hand back its report, it did not include the released records.
      if (runBefore && this.inFlight === runBefore) await runBefore;
      return this.syncNow();
    };
    return release.then(next, next);
  }

  /* ---------------- scheduling ---------------- */

  /** Sync soon (debounced). Safe to call on every local change. */
  schedule(delayMs: number = this.debounceMs): void {
    const now = this.now();
    const at = Math.max(now + Math.max(0, delayMs), this.notBefore);
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncNow();
    }, Math.max(0, at - now));
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Start reacting to local changes, connectivity and time. Idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;

    const unsubscribe = this.local.subscribe?.((stores) => {
      if (this.applying > 0) return;
      if (!stores.some((store) => store === 'settings' || isSyncedStoreName(store))) return;
      if (this.inFlight) this.changedWhileSyncing = true;
      else this.schedule();
    });
    if (unsubscribe) this.teardown.push(unsubscribe);

    if (this.events) {
      const events = this.events;
      const onOnline = () => {
        this.failures = 0;
        this.notBefore = 0;
        this.schedule(0);
      };
      const onOffline = () => {
        this.clearTimer();
        if (!this.inFlight) this.patch({ status: this.restingStatus() });
      };
      events.addEventListener('online', onOnline);
      events.addEventListener('offline', onOffline);
      this.teardown.push(() => {
        events.removeEventListener('online', onOnline);
        events.removeEventListener('offline', onOffline);
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisible = () => {
        if (pageIsVisible() && this.timer === null && !this.inFlight) this.schedule(0);
      };
      document.addEventListener('visibilitychange', onVisible);
      this.teardown.push(() => document.removeEventListener('visibilitychange', onVisible));
    }

    this.armPoll();
    this.schedule(0);
  }

  /**
   * Stop all timers and listeners and interrupt a running sync at its next step (its
   * report says `aborted`). What it already applied stays applied and is recorded, so
   * a later run simply continues. `syncNow()` still works after `stop()`.
   */
  stop(): void {
    this.runController?.abort();
    this.started = false;
    this.clearTimer();
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    for (const undo of this.teardown.splice(0)) undo();
  }

  private armPoll(): void {
    if (!this.started || this.pollIntervalMs <= 0) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (pageIsVisible() && this.timer === null && !this.inFlight) this.schedule(0);
      this.armPoll();
    }, this.pollIntervalMs);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /* ---------------- one sync run ---------------- */

  /**
   * Pull, then push, now. Never rejects: failures are in the returned report and in
   * `getState()`. A call during a running sync returns that run's promise.
   */
  syncNow(): Promise<SyncReport> {
    if (this.inFlight) return this.inFlight;
    this.clearTimer();
    this.changedWhileSyncing = false;
    const run: Promise<SyncReport> = this.enqueue(() => this.runExclusive(() => this.runSync()))
      .catch((error: unknown): SyncReport => {
        // Only reachable when the exclusive runner itself fails.
        const report = emptyReport();
        report.error = errorMessage(error);
        this.patch({ status: 'error', lastError: report.error });
        return report;
      })
      .finally(() => {
        if (this.inFlight === run) this.inFlight = null;
        if (this.started && this.changedWhileSyncing) this.schedule();
        this.changedWhileSyncing = false;
      });
    this.inFlight = run;
    return run;
  }

  private async runSync(): Promise<SyncReport> {
    const controller = new AbortController();
    this.runController = controller;
    try {
      const report = await this.runSyncOnce(controller.signal);
      this.patch({ lastReport: report });
      return report;
    } finally {
      if (this.runController === controller) this.runController = null;
    }
  }

  private async runSyncOnce(signal: AbortSignal): Promise<SyncReport> {
    const report = emptyReport();

    if (!this.isEnabled()) {
      report.skipped = 'disabled';
      this.patch({ status: 'disabled', pendingPush: 0, heldBack: 0 });
      return report;
    }
    const user = this.user;
    if (!user) {
      report.skipped = 'signed-out';
      this.patch({ status: 'signed-out', pendingPush: 0, heldBack: 0 });
      return report;
    }
    if (!this.isOnline()) {
      report.skipped = 'offline';
      // Local bookkeeping only — no remote call while offline.
      let counts: Partial<SyncState> = {};
      try {
        const link = await this.loadLink(user);
        const pending = await this.collectPending(link);
        await this.saveLink(link, false);
        report.heldBack = pending.held;
        report.unsyncable = pending.unsyncable;
        counts = { pendingPush: pending.rows.length, heldBack: pending.held };
      } catch {
        /* keep the previous counts */
      }
      this.patch({ status: 'offline', ...counts });
      return report;
    }

    this.patch({ status: 'syncing' });
    const progress: { pendingPush: number | null; heldBack: number | null } = { pendingPush: null, heldBack: null };
    try {
      const link: Link = { ...(await this.loadLink(user)), signal };
      this.assertActive(link);
      progress.heldBack = link.held.size;

      await this.pullAll(link, report);

      const pending = await this.collectPending(link);
      report.heldBack = pending.held;
      report.unsyncable = pending.unsyncable;
      progress.heldBack = pending.held;
      progress.pendingPush = pending.rows.length;

      const needsPull = await this.pushAll(link, pending.rows, report, progress);
      // A rejected row whose winner we have not pulled yet: fetch it now so one run converges.
      if (needsPull) await this.pullAll(link, report);
      await this.saveLink(link, false);

      this.failures = 0;
      this.notBefore = 0;
      if (this.user?.id !== user.id) {
        this.patch({ status: this.restingStatus() });
      } else {
        this.patch({
          status: 'idle',
          lastSyncedAt: this.now(),
          lastError: null,
          pendingPush: progress.pendingPush ?? 0,
          heldBack: progress.heldBack ?? 0,
        });
      }
    } catch (error) {
      report.error = errorMessage(error);
      if (
        error instanceof SyncInterruptedError ||
        signal.aborted ||
        this.user?.id !== user.id ||
        !this.isEnabled()
      ) {
        // Stopped, signed out, switched account or switched off mid-run: not a failure to retry.
        const reason: SyncInterruption =
          error instanceof SyncInterruptedError
            ? error.reason
            : this.user?.id !== user.id
              ? 'account-changed'
              : !this.isEnabled()
                ? 'disabled'
                : 'stopped';
        report.aborted = true;
        report.error = new SyncInterruptedError(reason).message;
        const counts: Partial<SyncState> = {};
        if (this.user?.id === user.id) {
          if (progress.pendingPush !== null) counts.pendingPush = progress.pendingPush;
          if (progress.heldBack !== null) counts.heldBack = progress.heldBack;
        }
        this.patch({ status: this.restingStatus(), ...counts });
        return report;
      }
      const counts: Partial<SyncState> = {};
      if (progress.pendingPush !== null) counts.pendingPush = progress.pendingPush;
      if (progress.heldBack !== null) counts.heldBack = progress.heldBack;
      if (!this.isOnline()) {
        this.patch({ status: 'offline', ...counts });
        return report;
      }
      this.failures += 1;
      this.patch({ status: 'error', lastError: report.error, ...counts });
      if (this.started) {
        this.notBefore = this.now() + this.retryDelay(this.failures);
        this.schedule(0);
      }
    }
    return report;
  }

  /** Exponential backoff with ±20 % jitter, never above `retryMaxMs`. */
  private retryDelay(failures: number): number {
    const exponential = this.retryBaseMs * 2 ** Math.min(failures - 1, 16);
    const jittered = Math.min(this.retryMaxMs, exponential) * (0.8 + 0.4 * this.random());
    return Math.round(Math.min(this.retryMaxMs, jittered));
  }

  /** Checked before and after every remote call: a run never outlives the reason it started. */
  private assertActive(link: Link): void {
    if (this.user?.id !== link.userId) throw new SyncInterruptedError('account-changed');
    if (link.signal?.aborted) throw new SyncInterruptedError('stopped');
    if (!this.isEnabled()) throw new SyncInterruptedError('disabled');
  }

  private scopeOf(link: Link): RemoteScope {
    return link.signal ? { userId: link.userId, signal: link.signal } : { userId: link.userId };
  }

  /* ---------------- per-account state ---------------- */

  private async loadLink(user: SyncUser): Promise<Link> {
    const linked = await this.local.getMeta<unknown>(SYNC_META.user);
    const linkedId = isPlainObject(linked) && typeof linked.id === 'string' ? linked.id : null;

    if (linkedId !== user.id) {
      // First time for this account on this device, or a different account than last time.
      const stale = linkedId ? [SYNC_META.cursor(linkedId), SYNC_META.pushed(linkedId), SYNC_META.held(linkedId)] : [];
      await this.local.deleteMeta([
        ...stale,
        SYNC_META.cursor(user.id),
        SYNC_META.pushed(user.id),
        SYNC_META.held(user.id),
      ]);
      const held = new Set<string>();
      if (!this.adoptAll) {
        for (const store of SYNCED_STORE_NAMES) {
          for (const record of await this.local.listAll(store)) held.add(recordKey(store, record.id));
        }
      }
      // The held-set is written before the link marker: a crash in between redoes this block.
      await this.local.setMeta(SYNC_META.held(user.id), Array.from(held));
      await this.local.setMeta(SYNC_META.user, { id: user.id });
      return { userId: user.id, cursor: 0, pushed: {}, held, pushedDirty: false, heldDirty: false };
    }

    const [rawCursor, rawPushed, rawHeld] = await Promise.all([
      this.local.getMeta<unknown>(SYNC_META.cursor(user.id)),
      this.local.getMeta<unknown>(SYNC_META.pushed(user.id)),
      this.local.getMeta<unknown>(SYNC_META.held(user.id)),
    ]);
    const cursor = typeof rawCursor === 'number' && Number.isSafeInteger(rawCursor) && rawCursor > 0 ? rawCursor : 0;
    const pushed: Record<string, number> = {};
    if (isPlainObject(rawPushed)) {
      for (const [key, version] of Object.entries(rawPushed)) {
        if (typeof version === 'number' && Number.isFinite(version)) pushed[key] = version;
      }
    }
    const held = new Set<string>();
    if (Array.isArray(rawHeld)) {
      for (const key of rawHeld) if (typeof key === 'string') held.add(key);
    }
    const link: Link = { userId: user.id, cursor, pushed, held, pushedDirty: false, heldDirty: false };
    if (this.adoptAll && held.size > 0) {
      held.clear();
      link.heldDirty = true;
    }
    return link;
  }

  private async saveLink(link: Link, withCursor: boolean): Promise<void> {
    // The cursor goes last: whatever it covers has been applied and recorded before.
    if (link.pushedDirty) {
      await this.local.setMeta(SYNC_META.pushed(link.userId), link.pushed);
      link.pushedDirty = false;
    }
    if (link.heldDirty) {
      await this.local.setMeta(SYNC_META.held(link.userId), Array.from(link.held));
      link.heldDirty = false;
    }
    if (withCursor) await this.local.setMeta(SYNC_META.cursor(link.userId), link.cursor);
  }

  /** Sign-out: forget this account's cursors. Local records are the user's and stay. */
  private async forgetLink(userId: string): Promise<void> {
    try {
      const linked = await this.local.getMeta<unknown>(SYNC_META.user);
      const keys = [SYNC_META.cursor(userId), SYNC_META.pushed(userId), SYNC_META.held(userId)];
      if (isPlainObject(linked) && linked.id === userId) keys.push(SYNC_META.user);
      await this.local.deleteMeta(keys);
    } catch {
      /* best effort: a link left behind is reset by loadLink when another account shows up */
    }
  }

  /* ---------------- pull ---------------- */

  private async pullAll(link: Link, report: SyncReport): Promise<void> {
    const scope = this.scopeOf(link);
    for (let page = 0; page < MAX_PULL_PAGES; page += 1) {
      this.assertActive(link);
      const rows: unknown = await this.remote.pull(link.cursor, this.pullLimit, scope);
      this.assertActive(link);
      if (!Array.isArray(rows)) throw new SyncRemoteError('The remote returned something that is not a list of rows.');
      if (rows.length === 0) return;

      const next = await this.applyRows(link, rows, report);
      if (next <= link.cursor) throw new SyncRemoteError('The remote returned rows without a usable cursor.');
      link.cursor = next;
      await this.saveLink(link, true);
      if (rows.length < this.pullLimit) return;
    }
  }

  /**
   * Validates and applies pulled rows (one local write per store). Returns the highest
   * `seq` seen; the caller decides whether the cursor moves. Invalid rows are counted
   * and dropped — the cursor still passes them, or one bad row would block sync forever.
   */
  private async applyRows(link: Link, rows: readonly unknown[], report: SyncReport): Promise<number> {
    let maxSeq = link.cursor;
    const groups = new Map<SyncedStoreName, Map<string, SyncedRecord>>();
    let settingsRow: PlainRow | null = null;

    for (const raw of rows) {
      const row = readRow(raw);
      if (!row) {
        report.invalidDropped += 1;
        // Still step over it when its position in the log is readable.
        const seq = isPlainObject(raw) ? raw.seq : undefined;
        if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq > maxSeq) maxSeq = seq;
        continue;
      }
      if (row.seq > maxSeq) maxSeq = row.seq;
      // The account has a row under this key, so the key is not "foreign" to it.
      if (link.held.delete(recordKey(row.store, row.id))) link.heldDirty = true;

      if (row.store === 'settings') {
        settingsRow = row;
        continue;
      }
      if (!isSyncedStoreName(row.store)) {
        report.invalidDropped += 1;
        continue;
      }
      const record = parseRecordRow(row.store, row);
      if (!record) {
        report.invalidDropped += 1;
        continue;
      }
      let group = groups.get(row.store);
      if (!group) {
        group = new Map();
        groups.set(row.store, group);
      }
      group.set(record.id, record);
    }

    for (const [store, group] of groups) {
      await this.applyStore(link, store, group as Map<string, SyncedStores[typeof store]>, report);
    }
    if (settingsRow) await this.applySettingsRow(link, settingsRow, report);
    return maxSeq;
  }

  private async applyStore<S extends SyncedStoreName>(
    link: Link,
    store: S,
    remoteRecords: Map<string, SyncedStores[S]>,
    report: SyncReport,
  ): Promise<void> {
    // Blob lookups are asynchronous and cannot happen inside the merge transaction: do them first.
    const blobs = new Map<string, LocalBlobLocation | null>();
    if (store === 'sources') {
      for (const record of remoteRecords.values()) {
        const source = record as SourceRecord;
        if (source.deletedAt != null || !source.blobKey) continue;
        if (source.kind !== 'local' && source.kind !== 'recording') continue;
        const current = await this.local.get('sources', source.id);
        if (current && current.deletedAt == null && current.storage !== undefined) continue;
        blobs.set(source.blobKey, await this.local.hasLocalBlob(source.blobKey));
      }
    }
    const context: MergeContext = { hasLocalBlob: (blobKey) => blobs.get(blobKey) ?? null };

    const outcomes: Outcome[] = [];
    this.applying += 1;
    try {
      await this.local.mergeMany(store, Array.from(remoteRecords.keys()), (id, current) => {
        const remote = remoteRecords.get(id);
        if (!remote) return null;
        const remoteVersion = versionOf(remote);
        if (current && resolveConflict(current, remote) === 'keep-local') {
          outcomes.push({ id, kind: 'kept', remoteVersion, localVersion: versionOf(current) });
          return null;
        }
        if (!current && remote.deletedAt != null) {
          // A deletion of something this device never had: nothing to remember.
          outcomes.push({ id, kind: 'ignored' });
          return null;
        }
        if (current && versionOf(current) === remoteVersion) {
          // Same version on both sides and the remote holds exactly what this device would
          // upload for it (typically its own push coming back): keep the local record as it
          // is, so device-local fields are never rewritten by a round trip.
          const own = toPushRow(store, current);
          if (own && stableStringify(own.row.data) === stableStringify(remote)) {
            outcomes.push({ id, kind: 'same', remoteVersion });
            return null;
          }
        }
        const merged = mergePulledRecord(store, remote, current, context);
        if (current && stableStringify(current) === stableStringify(merged)) {
          outcomes.push({ id, kind: 'same', remoteVersion });
          return null;
        }
        outcomes.push({ id, kind: 'written', remoteVersion });
        return merged;
      });
    } finally {
      this.applying -= 1;
    }

    // Only reached when the local transaction committed.
    for (const outcome of outcomes) {
      const key = recordKey(store, outcome.id);
      if (outcome.kind === 'written' || outcome.kind === 'same') {
        link.pushed[key] = outcome.remoteVersion;
        if (outcome.kind === 'written') report.pulled += 1;
      } else if (outcome.kind === 'ignored') {
        delete link.pushed[key];
      } else {
        // Not a conflict when the remote row is simply the version we already knew about.
        if (link.pushed[key] !== outcome.remoteVersion) report.conflictsKeptLocal += 1;
        // We thought the remote had our current version and it does not: send it again.
        if (link.pushed[key] === outcome.localVersion) delete link.pushed[key];
      }
      link.pushedDirty = true;
    }
  }

  private async applySettingsRow(link: Link, row: PlainRow, report: SyncReport): Promise<void> {
    if (row.id !== SETTINGS_ROW_ID || row.deletedAt !== null || !isPlainObject(row.data) || row.updatedAt <= 0) {
      report.invalidDropped += 1;
      return;
    }
    const remote = sanitizeSettings(row.data as Partial<Settings>);
    if (remote.updatedAt !== row.updatedAt) {
      report.invalidDropped += 1;
      return;
    }
    const local = await this.local.getSettings();
    if (row.updatedAt < local.updatedAt) {
      if (link.pushed[SETTINGS_KEY] !== row.updatedAt) report.conflictsKeptLocal += 1;
      if (link.pushed[SETTINGS_KEY] === local.updatedAt) delete link.pushed[SETTINGS_KEY];
      link.pushedDirty = true;
      return;
    }
    // Newer, or an exact tie (remote wins).
    const merged = mergePulledSettings(remote, local);
    if (stableStringify(merged) === stableStringify(local)) {
      link.pushed[SETTINGS_KEY] = row.updatedAt;
    } else {
      this.applying += 1;
      try {
        await this.local.applySettings(merged);
      } finally {
        this.applying -= 1;
      }
      report.pulled += 1;
      // Recorded from what is actually stored: if the host bumped `updatedAt` while
      // applying, the pulled settings must still not bounce straight back to the cloud.
      link.pushed[SETTINGS_KEY] = (await this.local.getSettings()).updatedAt;
    }
    link.pushedDirty = true;
  }

  /* ---------------- push ---------------- */

  private async collectPending(link: Link): Promise<{ rows: PendingRow[]; held: number; unsyncable: number }> {
    const rows: PendingRow[] = [];
    const present = new Set<string>();
    const counts = { held: 0, unsyncable: 0 };

    // Parents first, so a partially uploaded library is still readable.
    for (const store of SYNCED_STORE_NAMES) await this.collectStore(link, store, rows, present, counts);

    const settings = await this.local.getSettings();
    present.add(SETTINGS_KEY);
    // updatedAt 0 = untouched defaults: nothing worth uploading.
    if (settings.updatedAt > 0 && link.pushed[SETTINGS_KEY] !== settings.updatedAt) {
      const data = toRemoteSettings(settings);
      rows.push({
        row: { store: 'settings', id: SETTINGS_ROW_ID, updatedAt: settings.updatedAt, deletedAt: null, data },
        bytes: estimateJsonbBytes(data),
      });
    }

    // Keep the bookkeeping compact: forget records that no longer exist here (purged tombstones).
    for (const key of Object.keys(link.pushed)) {
      if (!present.has(key)) {
        delete link.pushed[key];
        link.pushedDirty = true;
      }
    }
    for (const key of Array.from(link.held)) {
      if (!present.has(key)) {
        link.held.delete(key);
        link.heldDirty = true;
      }
    }
    return { rows, held: counts.held, unsyncable: counts.unsyncable };
  }

  private async collectStore<S extends SyncedStoreName>(
    link: Link,
    store: S,
    rows: PendingRow[],
    present: Set<string>,
    counts: { held: number; unsyncable: number },
  ): Promise<void> {
    for (const record of await this.local.listAll(store)) {
      const key = recordKey(store, record.id);
      present.add(key);
      if (link.pushed[key] === versionOf(record)) continue;
      if (link.held.has(key)) {
        counts.held += 1;
        continue;
      }
      const pending = toPushRow(store, record);
      if (!pending) {
        counts.unsyncable += 1;
        continue;
      }
      rows.push(pending);
    }
  }

  /** Returns true when a rejected row's winner still has to be pulled. */
  private async pushAll(
    link: Link,
    pending: readonly PendingRow[],
    report: SyncReport,
    progress: { pendingPush: number | null },
  ): Promise<boolean> {
    const scope = this.scopeOf(link);
    let remaining = pending.length;
    let needsPull = false;

    for (const batch of batches(pending, this.pushBatchSize, MAX_PUSH_BATCH_BYTES)) {
      this.assertActive(link);
      const results: unknown = await this.remote.push(batch, scope);
      if (!Array.isArray(results)) throw new SyncRemoteError('The remote returned something that is not a list of results.');

      const verdicts = new Map<string, { accepted: boolean; seq: number | null }>();
      for (const result of results) {
        if (!isPlainObject(result) || typeof result.store !== 'string' || typeof result.id !== 'string') continue;
        if (typeof result.accepted !== 'boolean') continue;
        const seq = typeof result.seq === 'number' && Number.isSafeInteger(result.seq) ? result.seq : null;
        const key = recordKey(result.store, result.id);
        // One verdict per key; an "accepted" is never downgraded by a duplicate line.
        if (!verdicts.get(key)?.accepted) verdicts.set(key, { accepted: result.accepted, seq });
      }

      for (const row of batch) {
        const key = recordKey(row.store, row.id);
        const verdict = verdicts.get(key);
        if (!verdict) continue; // no answer for this row: it stays pending
        const version = versionOf(row);
        remaining -= 1;
        if (verdict.accepted) {
          link.pushed[key] = version;
          report.pushed += 1;
          continue;
        }
        report.rejectedByRemote += 1;
        if (verdict.seq !== null && verdict.seq > link.cursor) {
          // The winner is ahead of our cursor: an ordinary pull will bring it.
          link.pushed[key] = version;
          needsPull = true;
          continue;
        }
        // The winner is at or behind our cursor, so pulling forward will never show it
        // again (it happens when this device's clock ran behind). Fetch that one row.
        if (verdict.seq !== null && verdict.seq > 0) {
          const fetched: unknown = await this.remote.pull(verdict.seq - 1, 1, scope);
          this.assertActive(link);
          const winner = Array.isArray(fetched) ? readRow(fetched[0]) : null;
          link.pushed[key] = version;
          if (winner && winner.store === row.store && winner.id === row.id) {
            await this.applyRows(link, [winner], report);
          } else {
            // Rewritten in the meantime: it now sits above every cursor.
            needsPull = true;
          }
        } else {
          link.pushed[key] = version;
        }
      }
      link.pushedDirty = true;
      progress.pendingPush = remaining;
      await this.saveLink(link, false);
    }
    return needsPull;
  }
}
