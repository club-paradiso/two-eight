import {
  DEFAULT_SETTINGS,
  SYNCED_STORE_NAMES,
  type Settings,
  type SyncedRecord,
  type SyncedStoreName,
  type SyncedStores,
} from '@/lib/types';
import { now } from '@/lib/util';
import { DB_VERSION, emitChange, getDB, listAllRecords } from './db';
import { validateRecord } from './validate';
import type { IDBPDatabase } from 'idb';

/**
 * Backup = every user-authored record as one JSON document.
 * Media bytes are NOT embedded: videos are exported individually (they can be
 * gigabytes) and re-linked after a restore. Local thumbnails are kept because
 * they are small and make a restored library recognisable before re-linking.
 */

export const BACKUP_FORMAT = 'two-eight-backup';
/** Version of the backup document layout (independent of the IndexedDB schema version). */
export const BACKUP_VERSION = 2;

export type BackupStores = { [S in SyncedStoreName]: SyncedStores[S][] };

export interface BackupDocument {
  format: typeof BACKUP_FORMAT;
  version: number;
  schemaVersion: number;
  exportedAt: number;
  app: string;
  settings?: Partial<Settings>;
  stores: BackupStores;
}

export async function createBackup(settings?: Settings): Promise<BackupDocument> {
  const stores = {} as BackupStores;
  for (const name of SYNCED_STORE_NAMES) {
    // Tombstones are included so a restore on a synced device does not resurrect deletions.
    (stores as Record<string, unknown[]>)[name] = await listAllRecords(name);
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: DB_VERSION,
    exportedAt: now(),
    app: 'Two-Eight',
    settings: settings ? sanitizeSettings(settings) : undefined,
    stores,
  };
}

export function backupFileName(exportedAt: number): string {
  const d = new Date(exportedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `two-eight-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

export type BackupErrorCode = 'not-json' | 'not-a-backup' | 'newer-version' | 'too-large';

export class BackupError extends Error {
  constructor(
    public readonly code: BackupErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BackupError';
  }
}

export interface ParsedBackup {
  document: BackupDocument;
  /** Records dropped because they failed validation, per store. */
  rejected: Array<{ store: SyncedStoreName; reason: string }>;
  counts: Record<SyncedStoreName, number>;
}

/** 64 MB of JSON is far beyond any real library; anything bigger is not ours. */
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

/**
 * Document-level migrations. Index i upgrades backup version i+1 → i+2.
 * v1 → v2: `keyframes` store introduced; projects gained `tags` (was optional).
 */
const BACKUP_MIGRATIONS: Array<(doc: Record<string, unknown>) => void> = [
  (doc) => {
    const stores = (doc.stores ?? {}) as Record<string, unknown>;
    if (!Array.isArray(stores.keyframes)) stores.keyframes = [];
    if (Array.isArray(stores.projects)) {
      for (const project of stores.projects) {
        if (project && typeof project === 'object') {
          const p = project as Record<string, unknown>;
          if (!Array.isArray(p.tags)) p.tags = [];
          if (typeof p.notes !== 'string') p.notes = '';
          if (typeof p.favorite !== 'boolean') p.favorite = false;
        }
      }
    }
    doc.stores = stores;
    doc.version = 2;
  },
];

export function parseBackup(text: string): ParsedBackup {
  if (text.length > MAX_BACKUP_BYTES) throw new BackupError('too-large', 'Backup file is too large.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupError('not-json', 'The file is not valid JSON.');
  }
  if (!raw || typeof raw !== 'object' || (raw as Record<string, unknown>).format !== BACKUP_FORMAT) {
    throw new BackupError('not-a-backup', 'The file is not a Two-Eight backup.');
  }
  const doc = raw as Record<string, unknown>;
  const version = typeof doc.version === 'number' ? doc.version : 0;
  if (version < 1 || !Number.isInteger(version)) throw new BackupError('not-a-backup', 'Unknown backup version.');
  if (version > BACKUP_VERSION) {
    throw new BackupError('newer-version', 'This backup was made by a newer version of Two-Eight.');
  }
  for (let v = version; v < BACKUP_VERSION; v += 1) BACKUP_MIGRATIONS[v - 1]?.(doc);

  const inputStores = (doc.stores && typeof doc.stores === 'object' ? doc.stores : {}) as Record<string, unknown>;
  const stores = {} as BackupStores;
  const rejected: ParsedBackup['rejected'] = [];
  const counts = {} as Record<SyncedStoreName, number>;
  for (const name of SYNCED_STORE_NAMES) {
    const rows = Array.isArray(inputStores[name]) ? (inputStores[name] as unknown[]) : [];
    const valid: SyncedRecord[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const result = validateRecord(name, row);
      if (!result.ok) {
        rejected.push({ store: name, reason: result.reason });
        continue;
      }
      if (seen.has(result.value.id)) {
        rejected.push({ store: name, reason: 'duplicate id' });
        continue;
      }
      seen.add(result.value.id);
      valid.push(result.value);
    }
    (stores as Record<string, unknown[]>)[name] = valid;
    counts[name] = valid.filter((r) => !r.deletedAt).length;
  }

  const document: BackupDocument = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 1,
    exportedAt: typeof doc.exportedAt === 'number' ? doc.exportedAt : 0,
    app: 'Two-Eight',
    settings: doc.settings && typeof doc.settings === 'object' ? sanitizeSettings(doc.settings as Partial<Settings>) : undefined,
    stores,
  };
  return { document, rejected, counts };
}

/* ------------------------------------------------------------------ */
/* Restoring                                                           */
/* ------------------------------------------------------------------ */

export type RestoreMode =
  /** Keep what is here; add the backup; on the same id the newer `updatedAt` wins. */
  | 'merge'
  /** Wipe user records first, then load the backup exactly. */
  | 'replace';

export interface RestoreReport {
  written: number;
  skippedOlder: number;
  /** Sources whose media is not on this device after the restore. */
  needsRelink: number;
}

export async function restoreBackup(document: BackupDocument, mode: RestoreMode): Promise<RestoreReport> {
  const db = (await getDB()) as unknown as IDBPDatabase;
  const report: RestoreReport = { written: 0, skippedOlder: 0, needsRelink: 0 };

  // Blob keys that actually exist here, so restored sources can be marked honestly.
  const { idbStore, opfsStore } = await import('./blob-store');
  const present = new Map<string, 'opfs' | 'idb'>();
  for (const entry of await opfsStore.list().catch(() => [])) present.set(entry.key, 'opfs');
  for (const entry of await idbStore.list().catch(() => [])) if (!present.has(entry.key)) present.set(entry.key, 'idb');

  const tx = db.transaction([...SYNCED_STORE_NAMES], 'readwrite');
  for (const name of SYNCED_STORE_NAMES) {
    const store = tx.objectStore(name);
    if (mode === 'replace') await store.clear();
    for (const incoming of document.stores[name] as SyncedRecord[]) {
      let record: SyncedRecord = incoming;
      if (name === 'sources' && !record.deletedAt) {
        const source = { ...(record as SyncedStores['sources']) };
        if (source.kind === 'local' || source.kind === 'recording') {
          const where = source.blobKey ? present.get(source.blobKey) : undefined;
          if (where) {
            source.storage = where;
          } else {
            source.storage = 'none';
            report.needsRelink += 1;
          }
        }
        record = source;
      }
      if (mode === 'merge') {
        const existing = (await store.get(record.id)) as SyncedRecord | undefined;
        if (existing && existing.updatedAt >= record.updatedAt) {
          report.skippedOlder += 1;
          continue;
        }
      }
      await store.put(record);
      report.written += 1;
    }
  }
  await tx.done;
  emitChange([...SYNCED_STORE_NAMES]);
  return report;
}

/** Deletes every user record and stored media on this device. Used by "Erase everything". */
export async function eraseAllLocalData(): Promise<void> {
  const db = (await getDB()) as unknown as IDBPDatabase;
  const names = [...SYNCED_STORE_NAMES, 'analyses', 'blobs', 'meta'];
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) await tx.objectStore(name).clear();
  await tx.done;
  const { opfsStore } = await import('./blob-store');
  for (const entry of await opfsStore.list().catch(() => [])) await opfsStore.delete(entry.key);
  // Chunks of interrupted recordings live in their own database (see recording/journal.ts).
  const { clearRecordingJournal } = await import('@/engines/recording/journal');
  await clearRecordingJournal();
  emitChange(['projects', 'sources', 'sections', 'beatGrids', 'bookmarks', 'keyframes', 'sessions', 'collections', 'analyses', 'blobs', 'meta']);
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/** Keeps only known keys with the right primitive types; anything else falls back to the default. */
export function sanitizeSettings(raw: Partial<Settings>): Settings {
  // Never throws: a non-object (e.g. `null` parsed from a corrupt store) means "all defaults".
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const d = DEFAULT_SETTINGS;
  const oneOf = <T extends string | number>(value: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(value as T) ? (value as T) : fallback;
  const num = (value: unknown, min: number, max: number, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
  const camera = (input.camera && typeof input.camera === 'object' ? input.camera : {}) as Partial<Settings['camera']>;
  const dismissed: Record<string, true> = {};
  if (input.dismissed && typeof input.dismissed === 'object') {
    for (const [key, value] of Object.entries(input.dismissed)) {
      if (value === true && key.length <= 64) dismissed[key] = true;
    }
  }
  return {
    language: oneOf(input.language, ['system', 'ko', 'en'] as const, d.language),
    theme: oneOf(input.theme, ['system', 'dark', 'light'] as const, d.theme),
    motion: oneOf(input.motion, ['system', 'reduce'] as const, d.motion),
    profile: oneOf(input.profile, ['auto', 'lite', 'balanced', 'advanced'] as const, d.profile),
    dailyGoalMin: Math.round(num(input.dailyGoalMin, 0, 600, d.dailyGoalMin)),
    weeklyGoalMin: Math.round(num(input.weeklyGoalMin, 0, 4200, d.weeklyGoalMin)),
    keepAwake: bool(input.keepAwake, d.keepAwake),
    defaultRate: num(input.defaultRate, 0.25, 2, d.defaultRate),
    preservePitch: bool(input.preservePitch, d.preservePitch),
    countInBeats: oneOf(input.countInBeats, [0, 4, 8] as const, d.countInBeats),
    metronome: bool(input.metronome, d.metronome),
    metronomeVolume: num(input.metronomeVolume, 0, 1, d.metronomeVolume),
    spokenCount: bool(input.spokenCount, d.spokenCount),
    restBetweenLoopsSec: num(input.restBetweenLoopsSec, 0, 60, d.restBetweenLoopsSec),
    camera: {
      deviceId: typeof camera.deviceId === 'string' && camera.deviceId.length <= 256 ? camera.deviceId : undefined,
      facing: oneOf(camera.facing, ['user', 'environment'] as const, d.camera.facing),
      mirrorPreview: bool(camera.mirrorPreview, d.camera.mirrorPreview),
      recordAudio: bool(camera.recordAudio, d.camera.recordAudio),
    },
    voiceCommandsConsent: bool(input.voiceCommandsConsent, d.voiceCommandsConsent),
    cloudSyncEnabled: bool(input.cloudSyncEnabled, d.cloudSyncEnabled),
    dismissed,
    updatedAt: num(input.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}
