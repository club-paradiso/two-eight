import type { SyncState } from '@/engines/sync/types';

/**
 * What the cloud-sync status line says, decided from the engine's real state only.
 * Text is chosen by the component from these keys (i18n), numbers come straight from the engine.
 */

export type SyncStatusKey = 'off' | 'signed-out' | 'syncing' | 'offline' | 'error' | 'synced' | 'never';

export interface SyncStatusView {
  key: SyncStatusKey;
  tone: 'neutral' | 'success' | 'danger';
  /** When the last complete sync finished on this device; null = never in this session's account link. */
  lastSyncedAt: number | null;
  /** Local changes waiting to be uploaded. Shown only when > 0. */
  pending: number;
  /** Technical error text for the Details disclosure, when the state is an error. */
  detail: string | null;
}

export function syncStatusView(sync: SyncState): SyncStatusView {
  const base = { lastSyncedAt: sync.lastSyncedAt, pending: sync.pendingPush, detail: null };
  switch (sync.status) {
    case 'disabled':
      return { ...base, key: 'off', tone: 'neutral', pending: 0 };
    case 'signed-out':
      return { ...base, key: 'signed-out', tone: 'neutral', pending: 0 };
    case 'syncing':
      return { ...base, key: 'syncing', tone: 'neutral' };
    case 'offline':
      return { ...base, key: 'offline', tone: 'neutral' };
    case 'error':
      return { ...base, key: 'error', tone: 'danger', detail: sync.lastError };
    case 'idle':
      return sync.lastSyncedAt === null ? { ...base, key: 'never', tone: 'neutral' } : { ...base, key: 'synced', tone: 'success' };
  }
}

/** Upload progress as a 0..1 ratio; null when the total is unknown. */
export function uploadRatio(progress: { sent: number; total: number } | undefined): number | null {
  if (!progress || !(progress.total > 0)) return null;
  return Math.min(1, Math.max(0, progress.sent / progress.total));
}

/** True when the error is the user (or the app) cancelling, which is not a failure to report. */
export function isCancellation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Which cloud action a stored video offers. Upload / remove are offered only when they can
 * actually work: sync is ready, switched on, an account is signed in and the file is here.
 *   'tag-only'  a cloud copy exists but cannot be managed from here right now
 *   'other'     the copy belongs to a different account than the signed-in one
 */
export type CloudVideoAction = 'none' | 'upload' | 'uploading' | 'remove' | 'other' | 'tag-only';

export function cloudVideoAction(
  video: { cloudPath: string | null; missing: boolean },
  ctx: { usable: boolean; userId: string | null; uploading: boolean },
): CloudVideoAction {
  if (ctx.uploading) return 'uploading';
  if (!ctx.usable || !ctx.userId) return video.cloudPath ? 'tag-only' : 'none';
  if (video.cloudPath) return video.cloudPath.startsWith(`${ctx.userId}/`) ? 'remove' : 'other';
  return video.missing ? 'none' : 'upload';
}
