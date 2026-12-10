/**
 * Optional cloud sync — public API.
 *
 * Wiring (Settings screen), in order:
 *   1. `isCloudConfigured()` false → hide every cloud control (the app is complete without it).
 *   2. The user switches sync on → `await createSupabaseBackend()` (loads supabase-js on demand).
 *   3. Sign-in: `backend.auth.signInWithEmailOtp(email)`, then `verifyEmailOtp(email, code)`.
 *   4. `new SyncEngine(createIndexedDbLocalAdapter({ getSettings, applySettings, subscribeSettings }),
 *        backend.remote, { isEnabled: () => isCloudConfigured() && settings.cloudSyncEnabled })`,
 *      `backend.auth.onChange(user => engine.setUser(user))`, `engine.start()`, render
 *      `engine.getState()` through `engine.subscribe` (useSyncExternalStore-compatible).
 *   5. `state.heldBack > 0` → ask before uploading what was on the device already, then
 *      `engine.adoptLocalData()`.
 *   6. Media: only on an explicit per-video action → `backend.media.upload(blobKey, blob, { signal, onProgress })`;
 *      play cloud media with `backend.media.signedUrl(blobKey)`.
 *   7. Switching sync off → `engine.stop()`; sign-out → `backend.auth.signOut()`;
 *      "Delete cloud data and account" → `backend.auth.deleteAccount()`.
 *
 * The app does all of the above through `CloudSyncController` (controller.ts), created once
 * in src/hooks/use-cloud-sync.ts. Cloud copies of deleted sources are removed through the
 * queue in src/engines/storage/cloud-media.ts.
 */

export { CloudNotConfiguredError, inspectCloudConfig, isCloudConfigured, readCloudConfig } from './config';
export type { CloudConfig, CloudConfigProblem } from './config';
export { remoteAccepts, resolveConflict } from './conflict';
export {
  CloudCopyNotOwnedError,
  CloudSignedOutError,
  CloudSyncController,
  CloudVideoUnavailableError,
  parseCloudPath,
} from './controller';
export type { CloudBackendPhase, CloudSyncControllerDeps, CloudSyncSnapshot, CloudSyncStoragePort, CloudUploadProgress } from './controller';
export type { ConflictDecision } from './conflict';
export { SYNC_META, SyncEngine, SyncInterruptedError } from './engine';
export type { EventTargetLike, SyncEngineOptions, SyncInterruption } from './engine';
export { createIndexedDbLocalAdapter } from './local-indexeddb';
export type { IndexedDbLocalAdapterDeps } from './local-indexeddb';
export { isSyncableThumbnail, mergePulledRecord, mergePulledSettings, toRemotePayload, toRemoteSettings } from './payload';
export { MEDIA_BUCKET, createSupabaseBackend } from './supabase-backend';
export type { MediaUploadOptions, SupabaseBackend } from './supabase-backend';
export { TusError, isAbortError } from './tus';
export { SETTINGS_ROW_ID, SyncRemoteError } from './types';
export type {
  LocalAdapter,
  RemoteAdapter,
  RemotePushResult,
  RemotePushRow,
  RemoteRow,
  RemoteScope,
  SyncReport,
  SyncState,
  SyncStatus,
  SyncUser,
} from './types';
export { SyncInputError } from './validation';
