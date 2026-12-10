import { errorMessage } from '@/lib/util';
import type { SyncEngine } from './engine';
import type { SupabaseBackend } from './supabase-backend';
import { SyncRemoteError, type RemoteAdapter, type SyncReport, type SyncState, type SyncUser } from './types';
import { isValidBlobKey, isValidUserId } from './validation';

/**
 * The cloud-sync runtime the UI talks to: it owns the backend (loaded on demand), the
 * sync engine and the account, and exposes one observable snapshot.
 *
 * It holds the product rules that sit between the engine and the screen:
 *   - nothing syncs unless the user switched sync on for this device AND is signed in;
 *   - a video is uploaded only through `uploadVideo(sourceId)`, i.e. one explicit pick;
 *   - cloud copies of deleted sources are removed through the storage queue (the remover
 *     is registered only while an account is signed in, and only removes that account's paths);
 *   - after the account is deleted, sync is switched off and local cloud bookkeeping cleared.
 *
 * Framework-free and network-free by itself: backend, engine factory and storage access
 * are injected, so all of it runs in tests against fakes.
 */

/** What the controller needs from the device's storage layer. */
export interface CloudSyncStoragePort {
  /** The bytes of a source stored on this device, typed with the source's MIME type; null when not here. */
  loadVideo(sourceId: string): Promise<{ blobKey: string; blob: Blob } | null>;
  /** The source's blob key and cloud path, or null when it does not exist. */
  getSource(sourceId: string): Promise<{ blobKey?: string; cloudPath?: string } | null>;
  markCloudCopy(blobKey: string, cloudPath: string | null): Promise<unknown>;
  forgetCloudCopiesOf(userId: string): Promise<unknown>;
  setRemover(fn: ((paths: readonly string[]) => Promise<readonly string[]>) | null): () => void;
  flushRemovals(): Promise<unknown>;
  dropRemovals(match: (path: string) => boolean): Promise<unknown>;
}

export interface CloudSyncControllerDeps {
  loadBackend(): Promise<SupabaseBackend>;
  /** Must build the engine with `isEnabled` reading the same switch as `isEnabled` below. */
  createEngine(remote: RemoteAdapter): SyncEngine;
  /** The per-device opt-in (`settings.cloudSyncEnabled`). */
  isEnabled(): boolean;
  setEnabled(on: boolean): void;
  storage: CloudSyncStoragePort;
}

export type CloudBackendPhase = 'idle' | 'loading' | 'ready' | 'failed';

export interface CloudUploadProgress {
  sent: number;
  total: number;
}

export interface CloudSyncSnapshot {
  phase: CloudBackendPhase;
  /** Why loading the backend failed (technical text, for a Details disclosure). */
  loadError: string | null;
  /** False until the stored session has been read. */
  userKnown: boolean;
  user: SyncUser | null;
  /** The engine's own state; null until the backend is ready. */
  sync: SyncState | null;
  /** Uploads in progress, by source id. */
  uploads: Readonly<Record<string, CloudUploadProgress>>;
}

/** The action needs a signed-in account. */
export class CloudSignedOutError extends Error {
  constructor() {
    super('Not signed in.');
    this.name = 'CloudSignedOutError';
  }
}

/** The video's bytes are not on this device (or it has no media key). */
export class CloudVideoUnavailableError extends Error {
  constructor() {
    super('The video file is not on this device.');
    this.name = 'CloudVideoUnavailableError';
  }
}

/** The cloud copy belongs to a different account than the signed-in one. */
export class CloudCopyNotOwnedError extends Error {
  constructor() {
    super('The cloud copy belongs to another account.');
    this.name = 'CloudCopyNotOwnedError';
  }
}

/** `<user id>/<blob key>` → its parts, or null when the path has any other shape. */
export function parseCloudPath(path: string): { userId: string; blobKey: string } | null {
  const slash = path.indexOf('/');
  if (slash <= 0) return null;
  const userId = path.slice(0, slash);
  const blobKey = path.slice(slash + 1);
  return isValidUserId(userId) && isValidBlobKey(blobKey) ? { userId, blobKey } : null;
}

export class CloudSyncController {
  private snapshot: CloudSyncSnapshot = { phase: 'idle', loadError: null, userKnown: false, user: null, sync: null, uploads: {} };
  private readonly listeners = new Set<() => void>();
  private backend: SupabaseBackend | null = null;
  private engine: SyncEngine | null = null;
  private connecting: Promise<void> | null = null;
  private teardown: Array<() => void> = [];
  private undoRemover: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly deps: CloudSyncControllerDeps) {}

  /* ---------------- observable ---------------- */

  getSnapshot = (): CloudSyncSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private patch(next: Partial<CloudSyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        /* a broken subscriber must not break sync */
      }
    }
  }

  /* ---------------- lifecycle ---------------- */

  /**
   * Loads the backend, reads the stored session and builds the engine. Idempotent; after
   * a failure a new call tries again. The engine only starts when sync is switched on.
   */
  connect(): Promise<void> {
    if (this.snapshot.phase === 'ready') return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.patch({ phase: 'loading', loadError: null });
    const run = (async () => {
      try {
        const backend = await this.deps.loadBackend();
        if (this.disposed) return;
        const engine = this.deps.createEngine(backend.remote);
        this.backend = backend;
        this.engine = engine;
        this.teardown.push(engine.subscribe((state) => this.patch({ sync: state })));
        this.patch({ sync: engine.getState() });

        let user: SyncUser | null = null;
        try {
          user = await backend.auth.getUser();
        } catch {
          user = null; // an unreadable session is a signed-out one
        }
        this.applyUser(user);
        this.teardown.push(backend.auth.onChange((next) => this.applyUser(next)));
        this.patch({ phase: 'ready' });
        if (this.deps.isEnabled()) engine.start();
      } catch (error) {
        this.backend = null;
        this.engine = null;
        this.patch({ phase: 'failed', loadError: errorMessage(error) });
      } finally {
        this.connecting = null;
      }
    })();
    this.connecting = run;
    return run;
  }

  dispose(): void {
    this.disposed = true;
    this.engine?.stop();
    for (const undo of this.teardown.splice(0)) undo();
    this.undoRemover?.();
    this.undoRemover = null;
    this.listeners.clear();
  }

  private applyUser(user: SyncUser | null): void {
    const previous = this.snapshot.user;
    const changed = (previous?.id ?? null) !== (user?.id ?? null);
    this.engine?.setUser(user);
    this.patch({ user, userKnown: true });
    if (!changed && this.undoRemover) return;
    this.undoRemover?.();
    this.undoRemover = null;
    if (user) {
      this.undoRemover = this.deps.storage.setRemover((paths) => this.removeOwnPaths(user, paths));
      void this.deps.storage.flushRemovals();
    }
  }

  /** Removes the paths that belong to `user`; leaves other accounts' paths queued. */
  private async removeOwnPaths(user: SyncUser, paths: readonly string[]): Promise<string[]> {
    const backend = this.backend;
    if (!backend || this.snapshot.user?.id !== user.id) return [];
    const handled: string[] = [];
    for (const path of paths) {
      const parsed = parseCloudPath(path);
      if (!parsed) {
        handled.push(path); // can never name an object: drop it
        continue;
      }
      if (parsed.userId !== user.id) continue;
      try {
        await backend.media.remove(parsed.blobKey);
        handled.push(path);
      } catch {
        /* stays queued for the next try */
      }
    }
    return handled;
  }

  private requireReady(): { backend: SupabaseBackend; engine: SyncEngine } {
    if (!this.backend || !this.engine) throw new Error('Cloud sync is not loaded.');
    return { backend: this.backend, engine: this.engine };
  }

  private requireUser(): SyncUser {
    const user = this.snapshot.user;
    if (!user) throw new CloudSignedOutError();
    return user;
  }

  /* ---------------- account ---------------- */

  async sendCode(email: string): Promise<void> {
    await this.requireReady().backend.auth.signInWithEmailOtp(email);
  }

  async verifyCode(email: string, code: string): Promise<SyncUser> {
    const user = await this.requireReady().backend.auth.verifyEmailOtp(email, code);
    this.applyUser(user);
    return user;
  }

  /**
   * Signs out on this device and switches sync off, so the next sign-in (possibly with
   * another account) needs its own explicit opt-in. Local data stays.
   */
  async signOut(): Promise<void> {
    await this.requireReady().backend.auth.signOut();
    this.applyUser(null);
    this.setSyncEnabled(false);
  }

  /**
   * Deletes every cloud video and row of the account, then the account. On success sync
   * is switched off on this device and the local notes about cloud copies are cleared.
   * Data on the device stays.
   */
  async deleteAccount(): Promise<void> {
    const { backend, engine } = this.requireReady();
    const user = this.requireUser();
    await backend.auth.deleteAccount();
    this.deps.setEnabled(false);
    engine.stop();
    this.applyUser(null);
    const prefix = `${user.id}/`;
    await this.deps.storage.dropRemovals((path) => path.startsWith(prefix));
    await this.deps.storage.forgetCloudCopiesOf(user.id);
    // Refresh the engine's status (a disabled run makes no request).
    await engine.syncNow();
  }

  /* ---------------- syncing ---------------- */

  /** The explicit per-device opt-in. */
  setSyncEnabled(on: boolean): void {
    this.deps.setEnabled(on);
    const engine = this.engine;
    if (!engine) return;
    if (on) {
      engine.start();
    } else {
      engine.stop();
      void engine.syncNow(); // status → disabled, no request
    }
  }

  syncNow(): Promise<SyncReport> {
    return this.requireReady().engine.syncNow();
  }

  /** The user confirmed that what was on this device before signing in may go to this account. */
  adoptLocalData(): Promise<SyncReport> {
    return this.requireReady().engine.adoptLocalData();
  }

  /* ---------------- videos ---------------- */

  /** Uploads one video the user picked. Resolves to the cloud path. */
  async uploadVideo(sourceId: string, signal?: AbortSignal): Promise<string> {
    const { backend } = this.requireReady();
    const user = this.requireUser();
    const video = await this.deps.storage.loadVideo(sourceId);
    if (!video) throw new CloudVideoUnavailableError();
    const setProgress = (sent: number, total: number) => this.patch({ uploads: { ...this.snapshot.uploads, [sourceId]: { sent, total } } });
    setProgress(0, video.blob.size);
    try {
      const result = await backend.media.upload(video.blobKey, video.blob, { signal, onProgress: setProgress });
      if (this.snapshot.user?.id !== user.id) throw new CloudSignedOutError();
      await this.deps.storage.markCloudCopy(video.blobKey, result.path);
      return result.path;
    } finally {
      const { [sourceId]: _done, ...rest } = this.snapshot.uploads;
      this.patch({ uploads: rest });
    }
  }

  /**
   * A short-lived signed link to stream a source's cloud copy, for when its bytes are not on this
   * device. Connects first if needed. Only the signed-in owner of the copy gets a link.
   */
  async playbackUrl(sourceId: string): Promise<string> {
    await this.connect();
    const { backend } = this.requireReady();
    const user = this.requireUser();
    const source = await this.deps.storage.getSource(sourceId);
    const parsed = source?.cloudPath ? parseCloudPath(source.cloudPath) : null;
    if (!source || !parsed) throw new CloudVideoUnavailableError();
    if (parsed.userId !== user.id) throw new CloudCopyNotOwnedError();
    return backend.media.signedUrl(parsed.blobKey);
  }

  /** Removes the cloud copy of a source (the copy on this device stays). */
  async removeCloudCopy(sourceId: string): Promise<void> {
    const { backend } = this.requireReady();
    const user = this.requireUser();
    const source = await this.deps.storage.getSource(sourceId);
    const parsed = source?.cloudPath ? parseCloudPath(source.cloudPath) : null;
    if (!source || !parsed) throw new SyncRemoteError('This video has no cloud copy.');
    if (parsed.userId !== user.id) throw new CloudCopyNotOwnedError();
    await backend.media.remove(parsed.blobKey);
    await this.deps.storage.markCloudCopy(source.blobKey ?? parsed.blobKey, null);
  }
}
