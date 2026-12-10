import { describe, expect, it } from 'vitest';
import type { SyncState } from '@/engines/sync/types';
import { cloudVideoAction, isCancellation, syncStatusView, uploadRatio } from './cloud-sync-logic';

const state = (patch: Partial<SyncState>): SyncState => ({
  status: 'idle',
  lastSyncedAt: null,
  lastError: null,
  pendingPush: 0,
  heldBack: 0,
  user: null,
  lastReport: null,
  ...patch,
});

describe('syncStatusView', () => {
  it('says "off" and hides pending counts when sync is switched off', () => {
    expect(syncStatusView(state({ status: 'disabled', pendingPush: 4 }))).toMatchObject({ key: 'off', pending: 0, detail: null });
  });

  it('distinguishes never synced from synced, using the engine’s own time', () => {
    expect(syncStatusView(state({ status: 'idle' })).key).toBe('never');
    expect(syncStatusView(state({ status: 'idle', lastSyncedAt: 1234, pendingPush: 2 }))).toMatchObject({
      key: 'synced',
      tone: 'success',
      lastSyncedAt: 1234,
      pending: 2,
    });
  });

  it('carries the engine error for the Details disclosure', () => {
    expect(syncStatusView(state({ status: 'error', lastError: 'push_records: 500', lastSyncedAt: 9 }))).toMatchObject({
      key: 'error',
      tone: 'danger',
      detail: 'push_records: 500',
      lastSyncedAt: 9,
    });
  });

  it('maps the remaining statuses', () => {
    expect(syncStatusView(state({ status: 'syncing' })).key).toBe('syncing');
    expect(syncStatusView(state({ status: 'offline', pendingPush: 3 }))).toMatchObject({ key: 'offline', pending: 3 });
    expect(syncStatusView(state({ status: 'signed-out' })).key).toBe('signed-out');
  });
});

describe('uploadRatio', () => {
  it('is null without a known total and clamps to 0..1', () => {
    expect(uploadRatio(undefined)).toBeNull();
    expect(uploadRatio({ sent: 5, total: 0 })).toBeNull();
    expect(uploadRatio({ sent: 5, total: 10 })).toBe(0.5);
    expect(uploadRatio({ sent: 20, total: 10 })).toBe(1);
  });
});

describe('isCancellation', () => {
  it('recognises AbortError only', () => {
    expect(isCancellation(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isCancellation(new Error('boom'))).toBe(false);
    expect(isCancellation(null)).toBe(false);
  });
});

describe('cloudVideoAction', () => {
  const ready = { usable: true, userId: 'u1', uploading: false };
  it('offers upload only when sync is usable and the file is here', () => {
    expect(cloudVideoAction({ cloudPath: null, missing: false }, ready)).toBe('upload');
    expect(cloudVideoAction({ cloudPath: null, missing: true }, ready)).toBe('none');
    expect(cloudVideoAction({ cloudPath: null, missing: false }, { ...ready, usable: false })).toBe('none');
    expect(cloudVideoAction({ cloudPath: null, missing: false }, { ...ready, userId: null })).toBe('none');
  });
  it('offers removal only for the signed-in account’s copy', () => {
    expect(cloudVideoAction({ cloudPath: 'u1/k', missing: false }, ready)).toBe('remove');
    expect(cloudVideoAction({ cloudPath: 'u2/k', missing: false }, ready)).toBe('other');
    expect(cloudVideoAction({ cloudPath: 'u1/k', missing: false }, { ...ready, usable: false })).toBe('tag-only');
  });
  it('shows progress while uploading', () => {
    expect(cloudVideoAction({ cloudPath: null, missing: false }, { ...ready, uploading: true })).toBe('uploading');
  });
});
