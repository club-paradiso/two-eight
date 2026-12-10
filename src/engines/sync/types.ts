import type { BlobLocation, Settings, SyncedStoreName, SyncedStores } from '@/lib/types';

/**
 * Contracts of the optional cloud-sync module.
 *
 * The engine only ever talks to these two interfaces:
 *   LocalAdapter  — this device (IndexedDB in the app, a Map in tests)
 *   RemoteAdapter — the user's rows in the cloud (Supabase in the app, a Map in tests)
 * so every rule of the sync protocol is testable without a network.
 */

export type SyncStatus = 'disabled' | 'signed-out' | 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncUser {
  id: string;
  email: string | null;
}

export interface SyncState {
  status: SyncStatus;
  /** When the last complete pull + push finished on this device. */
  lastSyncedAt: number | null;
  lastError: string | null;
  /** Local changes waiting to be uploaded (held-back and unsyncable records not counted). */
  pendingPush: number;
  /**
   * Records that were on this device before the current account was linked and that
   * the account does not have. They are NOT uploaded until the user confirms
   * (`SyncEngine.adoptLocalData()`), see the ownership note in engine.ts.
   */
  heldBack: number;
  user: SyncUser | null;
  /** The report of the most recent run (also skipped and failed ones), or null before the first. */
  lastReport: SyncReport | null;
}

export type RemoteStoreName = SyncedStoreName | 'settings';

/** The single settings row: store 'settings', this id. */
export const SETTINGS_ROW_ID = 'app';

/**
 * One row as the cloud holds it. Everything in here is UNTRUSTED when it comes back
 * from `pull`: the static types describe what a well-behaved remote sends, the engine
 * re-checks every field at run time.
 */
export interface RemoteRow {
  store: RemoteStoreName;
  id: string;
  /** Client clock (ms) of the write. Decides conflicts. */
  updatedAt: number;
  deletedAt: number | null;
  data: unknown;
  /** Server-assigned change cursor, strictly increasing per accepted write. */
  seq: number;
}

export type RemotePushRow = Omit<RemoteRow, 'seq'>;

export interface RemotePushResult {
  store: string;
  id: string;
  /** False when the remote already holds a newer (or equally new) version. */
  accepted: boolean;
  /** Accepted: the row's new cursor value. Rejected: the cursor value of the stored winner (null if unknown). */
  seq: number | null;
}

/**
 * The account the engine believes it is syncing. Adapters pass it on so the BACKEND
 * refuses the call when the session meanwhile belongs to somebody else (a sign-in
 * that lands in the middle of a sync must never write one account's rows into another).
 */
export interface RemoteScope {
  userId: string;
  /** Aborted when the engine is stopped or the account changes; adapters should cancel the request. */
  signal?: AbortSignal;
}

export interface RemoteAdapter {
  /** Rows with seq > cursor, ascending, at most `limit`. */
  pull(cursor: number, limit: number, scope?: RemoteScope): Promise<RemoteRow[]>;
  /** Returns per-row acceptance (last-writer-wins is decided remotely). */
  push(rows: RemotePushRow[], scope?: RemoteScope): Promise<RemotePushResult[]>;
}

/** Where a media blob lives on this device when it is actually here. */
export type LocalBlobLocation = Extract<BlobLocation, 'opfs' | 'idb'>;

/** What the engine needs from the device. All records keep their own timestamps. */
export interface LocalAdapter {
  /** Every record of a store, tombstones included. */
  listAll<S extends SyncedStoreName>(store: S): Promise<SyncedStores[S][]>;
  /** One record, tombstones included. */
  get<S extends SyncedStoreName>(store: S, id: string): Promise<SyncedStores[S] | undefined>;
  /**
   * Read-merge-write in ONE local transaction per call. For each id the current local
   * record (or undefined) is passed to `merge`; a returned record is stored exactly as
   * given (no timestamp bump), `null` leaves the store untouched. Resolves to the number
   * of records written, and writes nothing at all when it rejects.
   *
   * `merge` is synchronous on purpose: the decision must be made against the value read
   * in the same transaction, otherwise an edit the user makes in between would be lost.
   */
  mergeMany<S extends SyncedStoreName>(
    store: S,
    ids: readonly string[],
    merge: (id: string, local: SyncedStores[S] | undefined) => SyncedStores[S] | null,
  ): Promise<number>;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
  deleteMeta(keys: readonly string[]): Promise<void>;
  getSettings(): Settings | Promise<Settings>;
  /** Must store the object as given — in particular without touching `updatedAt`. */
  applySettings(settings: Settings): void | Promise<void>;
  /** Where the bytes for `blobKey` are on this device, or null when they are not here. */
  hasLocalBlob(blobKey: string): Promise<LocalBlobLocation | null>;
  /** Local change notifications (store names; 'settings' for the settings object). */
  subscribe?(listener: (stores: readonly string[]) => void): () => void;
}

export interface SyncReport {
  /** Remote rows that changed something on this device (records + settings). */
  pulled: number;
  /** Local rows the remote accepted. */
  pushed: number;
  /** Local rows the remote refused because it holds a newer or equally new version. */
  rejectedByRemote: number;
  /** Pulled rows that failed validation. Counted, never written. */
  invalidDropped: number;
  /** Pulled rows that lost against a newer local version (the local one is pushed instead). */
  conflictsKeptLocal: number;
  /** Local rows not uploaded because adopting pre-existing local data was not confirmed. */
  heldBack: number;
  /** Local rows that cannot be uploaded (fail validation or exceed the row size limit). */
  unsyncable: number;
  /** Set when the run did nothing because of the engine's state. */
  skipped: 'disabled' | 'signed-out' | 'offline' | null;
  /**
   * True when the run was interrupted on purpose (`stop()`, sign-out, account switch,
   * sync switched off). Not a failure: no retry is scheduled.
   */
  aborted: boolean;
  /** Set when the run stopped early. Whatever was applied before stays applied. */
  error: string | null;
}

/** Thrown by remote adapters. `code` is the backend's own error code when it has one. */
export class SyncRemoteError extends Error {
  constructor(
    message: string,
    public readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'SyncRemoteError';
  }
}
