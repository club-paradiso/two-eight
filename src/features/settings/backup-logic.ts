import { BackupError, MAX_BACKUP_BYTES, sanitizeSettings, type BackupErrorCode, type ParsedBackup } from '@/engines/storage/backup';
import { SYNCED_STORE_NAMES, type Settings, type SyncedRecord, type SyncedStoreName } from '@/lib/types';

/**
 * Pure helpers behind the backup & restore UI: what to show before a restore,
 * which message explains a failure, and which settings a restore may change.
 */

/** Every way picking a backup file can fail before anything is written. */
export type BackupProblem = BackupErrorCode | 'read-failed';

export function backupProblemOf(error: unknown): BackupProblem {
  if (error instanceof BackupError) return error.code;
  // A BackupError that crossed a realm boundary (or a bundler duplicate) still carries its code.
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'BackupError') {
    const code = (error as { code?: unknown }).code;
    if (code === 'not-json' || code === 'not-a-backup' || code === 'newer-version' || code === 'too-large') return code;
  }
  return 'read-failed';
}

/** Checked before the file is read at all, so a wrong multi-gigabyte pick never lands in memory. */
export function fileSizeProblem(sizeBytes: number): BackupProblem | null {
  return sizeBytes > MAX_BACKUP_BYTES ? 'too-large' : null;
}

export interface BackupSummary {
  /** null when the file does not say (or says 0). */
  exportedAt: number | null;
  /** Live records per store, in the app's store order. */
  counts: Array<{ store: SyncedStoreName; count: number }>;
  totalLive: number;
  /** Tombstones carried so deletions stay deleted. */
  deletedCount: number;
  rejected: Array<{ store: SyncedStoreName; count: number; reasons: string[] }>;
  rejectedTotal: number;
  /** Live local / recorded videos: their bytes are never in a backup. */
  videoFiles: number;
  hasSettings: boolean;
  /** Nothing at all to restore. */
  isEmpty: boolean;
}

export function summarizeBackup(parsed: ParsedBackup): BackupSummary {
  const { document } = parsed;
  const counts = SYNCED_STORE_NAMES.map((store) => ({ store, count: parsed.counts[store] ?? 0 }));
  const totalLive = counts.reduce((sum, entry) => sum + entry.count, 0);
  let deletedCount = 0;
  for (const store of SYNCED_STORE_NAMES) {
    for (const record of document.stores[store] as SyncedRecord[]) if (record.deletedAt) deletedCount += 1;
  }
  const videoFiles = document.stores.sources.filter((s) => !s.deletedAt && (s.kind === 'local' || s.kind === 'recording')).length;

  const byStore = new Map<SyncedStoreName, { count: number; reasons: Set<string> }>();
  for (const entry of parsed.rejected) {
    const current = byStore.get(entry.store) ?? { count: 0, reasons: new Set<string>() };
    current.count += 1;
    current.reasons.add(entry.reason);
    byStore.set(entry.store, current);
  }
  const rejected = SYNCED_STORE_NAMES.filter((store) => byStore.has(store)).map((store) => {
    const entry = byStore.get(store)!;
    return { store, count: entry.count, reasons: [...entry.reasons] };
  });

  return {
    exportedAt: document.exportedAt > 0 ? document.exportedAt : null,
    counts,
    totalLive,
    deletedCount,
    rejected,
    rejectedTotal: parsed.rejected.length,
    videoFiles,
    hasSettings: document.settings !== undefined,
    isEmpty: totalLive === 0 && deletedCount === 0,
  };
}

/**
 * Settings a restore may apply. Device-bound choices are kept from this device:
 * the analysis profile fits this hardware, a camera id only exists here, and consent
 * to cloud sync or a browser speech service is not transferable from another device.
 */
export function mergeRestoredSettings(local: Settings, incoming: Partial<Settings>, stamp: number): Settings {
  const restored = sanitizeSettings(incoming);
  return sanitizeSettings({
    ...restored,
    profile: local.profile,
    cloudSyncEnabled: local.cloudSyncEnabled,
    voiceCommandsConsent: local.voiceCommandsConsent,
    camera: { ...restored.camera, deviceId: local.camera.deviceId },
    dismissed: { ...local.dismissed, ...restored.dismissed },
    updatedAt: stamp,
  });
}
