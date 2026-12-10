import { isSafeImageRef } from '@/engines/storage/validate';
import type { KeyFrame, Project, Settings, SourceRecord, SyncedStoreName, SyncedStores } from '@/lib/types';
import type { LocalBlobLocation } from './types';

/**
 * What leaves the device and what stays.
 *
 * Device-local fields are stripped before a record is pushed and re-attached from
 * the local copy when a record is pulled:
 *
 *   SourceRecord.storage      where the media bytes live on THIS device
 *   KeyFrame.thumb            local JPEG data URL
 *   Project.thumbnail         synced only when small or a YouTube thumbnail URL (below)
 *   SourceRecord.thumbnailUrl same rule as Project.thumbnail
 *   Settings                  cloudSyncEnabled, voiceCommandsConsent, profile, camera.deviceId
 *
 * A thumbnail that is too big to sync is treated like any other device-local value:
 * it stays where it is, and a pull never overwrites it with "nothing".
 */

/** Data URLs above this are kept on the device. They are ASCII, so characters = bytes. */
export const MAX_SYNCED_THUMBNAIL_BYTES = 40_000;

/** True for the only thumbnail values that are allowed to leave (or enter) the device. */
export function isSyncableThumbnail(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.startsWith('data:')) return value.length <= MAX_SYNCED_THUMBNAIL_BYTES && isSafeImageRef(value);
  if (value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'i.ytimg.com';
  } catch {
    return false;
  }
}

function withoutUndefined<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) if (entry !== undefined) out[key] = entry;
  return out as T;
}

/**
 * The JSON that is uploaded for a record: the record minus its device-local fields.
 * Tombstones pass through unchanged (they carry no such fields).
 */
export function toRemotePayload<S extends SyncedStoreName>(store: S, record: SyncedStores[S]): unknown {
  const out: Record<string, unknown> = { ...(record as unknown as Record<string, unknown>) };
  if (store === 'sources') {
    delete out.storage;
    if (!isSyncableThumbnail(out.thumbnailUrl)) delete out.thumbnailUrl;
  } else if (store === 'keyframes') {
    delete out.thumb;
  } else if (store === 'projects') {
    if (!isSyncableThumbnail(out.thumbnail)) delete out.thumbnail;
  }
  return withoutUndefined(out);
}

export interface MergeContext {
  /** Where the bytes for a blob key live on this device; null when they are not here. */
  hasLocalBlob(blobKey: string): LocalBlobLocation | null;
}

/**
 * A remote thumbnail is used when it is syncable; otherwise the local value survives,
 * but only if it is itself a local-only value. A local value that would have been
 * synced and is missing remotely was removed on purpose by another device.
 */
function mergeThumbnail(remote: string | undefined, local: string | undefined): string | undefined {
  if (isSyncableThumbnail(remote)) return remote;
  if (local !== undefined && !isSyncableThumbnail(local)) return local;
  return undefined;
}

function mergeSource(remote: SourceRecord, local: SourceRecord | undefined, ctx: MergeContext): SourceRecord {
  // Whatever a remote row claims about `storage` is ignored: it describes another device.
  const { storage: _remoteStorage, ...rest } = remote;
  const merged: SourceRecord = { ...rest };

  merged.thumbnailUrl = mergeThumbnail(remote.thumbnailUrl, local?.thumbnailUrl);

  if (local?.storage !== undefined) {
    merged.storage = local.storage;
  } else if (remote.kind === 'local' || remote.kind === 'recording') {
    // No local knowledge: say honestly whether the bytes are on this device.
    merged.storage = (remote.blobKey ? ctx.hasLocalBlob(remote.blobKey) : null) ?? 'none';
  }
  return withoutUndefined(merged);
}

function mergeKeyFrame(remote: KeyFrame, local: KeyFrame | undefined): KeyFrame {
  const { thumb: _remoteThumb, ...rest } = remote;
  const merged: KeyFrame = { ...rest };
  if (local?.thumb !== undefined) merged.thumb = local.thumb;
  return merged;
}

function mergeProject(remote: Project, local: Project | undefined): Project {
  return withoutUndefined({ ...remote, thumbnail: mergeThumbnail(remote.thumbnail, local?.thumbnail) });
}

/**
 * The record to store locally when a pulled row wins: the remote content with this
 * device's own device-local fields re-attached. `remote` must already be validated.
 * A local tombstone contributes nothing (it has no device-local fields left).
 */
export function mergePulledRecord<S extends SyncedStoreName>(
  store: S,
  remote: SyncedStores[S],
  local: SyncedStores[S] | undefined,
  ctx: MergeContext,
): SyncedStores[S] {
  if (remote.deletedAt != null) return remote;
  const base = local && local.deletedAt == null ? local : undefined;
  switch (store) {
    case 'sources':
      return mergeSource(remote as SourceRecord, base as SourceRecord | undefined, ctx) as SyncedStores[S];
    case 'keyframes':
      return mergeKeyFrame(remote as KeyFrame, base as KeyFrame | undefined) as SyncedStores[S];
    case 'projects':
      return mergeProject(remote as Project, base as Project | undefined) as SyncedStores[S];
    default:
      return remote;
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/**
 * Settings sync as one row, minus the choices that belong to a device:
 *   cloudSyncEnabled     — turning sync on is a per-device opt-in; a pulled value must never switch it
 *   voiceCommandsConsent — consent given to one browser's speech service is not consent for another
 *   profile              — the performance profile depends on the hardware
 *   camera.deviceId      — device ids are meaningless elsewhere
 */
export function toRemoteSettings(settings: Settings): unknown {
  const { cloudSyncEnabled: _c, voiceCommandsConsent: _v, profile: _p, camera, ...rest } = settings;
  const { deviceId: _d, ...sharedCamera } = camera;
  return { ...rest, camera: sharedCamera };
}

/** Pulled settings (already sanitized) with this device's device-local choices kept. */
export function mergePulledSettings(remote: Settings, local: Settings): Settings {
  return {
    ...remote,
    cloudSyncEnabled: local.cloudSyncEnabled,
    voiceCommandsConsent: local.voiceCommandsConsent,
    profile: local.profile,
    camera: { ...remote.camera, deviceId: local.camera.deviceId },
  };
}

/* ------------------------------------------------------------------ */
/* Helpers shared with the engine                                      */
/* ------------------------------------------------------------------ */

/** Key order independent JSON, for "did anything actually change" checks. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry === undefined ? null : entry)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${stableStringify(entry)}`);
  }
  return `{${parts.join(',')}}`;
}

const utf8 = new TextEncoder();

/**
 * Upper bound for the size PostgreSQL reports for this value stored as `jsonb`
 * (the `records_data_size_check` constraint measures exactly that, uncompressed).
 * jsonb is larger than the JSON text for number-heavy data — a one-digit number
 * costs about 12 bytes — so the text length would under-estimate. Deliberately
 * pessimistic: a false "too large" only keeps one record local.
 */
export function estimateJsonbBytes(value: unknown): number {
  if (value === null || value === undefined || typeof value === 'boolean') return 4;
  if (typeof value === 'number') return 28;
  if (typeof value === 'string') return 8 + utf8.encode(value).length;
  if (Array.isArray(value)) {
    let size = 12;
    for (const entry of value) size += estimateJsonbBytes(entry);
    return size;
  }
  if (typeof value === 'object') {
    let size = 12;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue;
      size += 8 + utf8.encode(key).length + estimateJsonbBytes(entry);
    }
    return size;
  }
  return 4;
}

/** Client-side row limit, safely below the server's 600 000 byte check. */
export const MAX_REMOTE_ROW_BYTES = 560_000;
