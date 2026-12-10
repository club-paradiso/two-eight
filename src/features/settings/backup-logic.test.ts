import { describe, expect, it } from 'vitest';
import { BACKUP_FORMAT, BACKUP_VERSION, BackupError, MAX_BACKUP_BYTES, parseBackup } from '@/engines/storage/backup';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/types';
import { dictionaries } from '@/i18n/dictionary';
import { backupProblemOf, fileSizeProblem, mergeRestoredSettings, summarizeBackup, type BackupProblem } from './backup-logic';

const T = 1_760_000_000_000;

function backupText(stores: Record<string, unknown[]>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, schemaVersion: 2, exportedAt: T, app: 'Two-Eight', stores, ...extra });
}

const project = (id: string, deletedAt?: number) =>
  deletedAt
    ? { id, createdAt: T, updatedAt: T, deletedAt }
    : { id, createdAt: T, updatedAt: T, title: `Project ${id}`, tags: [], status: 'new', favorite: false, notes: '' };

const source = (id: string, kind: 'local' | 'youtube' | 'recording') => ({
  id,
  createdAt: T,
  updatedAt: T,
  projectId: 'p1',
  kind,
  role: 'reference',
  title: id,
  ...(kind === 'youtube' ? { youtubeId: 'dQw4w9WgXcQ', storage: 'none' } : { storage: 'opfs', blobKey: `blob-${id}` }),
});

describe('backupProblemOf', () => {
  it('passes BackupError codes through', () => {
    for (const code of ['not-json', 'not-a-backup', 'newer-version', 'too-large'] as const) {
      expect(backupProblemOf(new BackupError(code, 'x'))).toBe(code);
    }
  });

  it('maps what parseBackup really throws', () => {
    const problem = (text: string) => {
      try {
        parseBackup(text);
        return null;
      } catch (error) {
        return backupProblemOf(error);
      }
    };
    expect(problem('{ not json')).toBe('not-json');
    expect(problem('')).toBe('not-json');
    expect(problem('{"hello":"world"}')).toBe('not-a-backup');
    expect(problem(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION + 1, stores: {} }))).toBe('newer-version');
  });

  it('recognises a BackupError-shaped object from another bundle copy', () => {
    expect(backupProblemOf({ name: 'BackupError', code: 'newer-version' })).toBe('newer-version');
    expect(backupProblemOf({ name: 'BackupError', code: 'something-else' })).toBe('read-failed');
  });

  it('treats anything else as a read failure', () => {
    expect(backupProblemOf(new DOMException('gone', 'NotReadableError'))).toBe('read-failed');
    expect(backupProblemOf('oops')).toBe('read-failed');
    expect(backupProblemOf(undefined)).toBe('read-failed');
  });

  it('every problem has a message in both languages', () => {
    const problems: BackupProblem[] = ['not-json', 'not-a-backup', 'newer-version', 'too-large', 'read-failed'];
    for (const lang of ['en', 'ko'] as const) {
      for (const problem of problems) expect(dictionaries[lang].settings.backup.errors[problem].length).toBeGreaterThan(10);
    }
  });
});

describe('fileSizeProblem', () => {
  it('flags files over the limit before reading them', () => {
    expect(fileSizeProblem(MAX_BACKUP_BYTES + 1)).toBe('too-large');
    expect(fileSizeProblem(MAX_BACKUP_BYTES)).toBeNull();
    expect(fileSizeProblem(0)).toBeNull();
  });
});

describe('summarizeBackup', () => {
  it('counts live records per store, deletions, rejects and video files', () => {
    const parsed = parseBackup(
      backupText(
        {
          projects: [project('p1'), project('p2'), project('p3', T + 5), { id: 'bad' }],
          sources: [source('s1', 'local'), source('s2', 'youtube'), source('s3', 'recording')],
          sections: [],
          sessions: [{ nope: true }, { nope: true }],
        },
        { settings: { theme: 'light' } },
      ),
    );
    const summary = summarizeBackup(parsed);
    const count = (store: string) => summary.counts.find((c) => c.store === store)?.count;
    expect(count('projects')).toBe(2);
    expect(count('sources')).toBe(3);
    expect(count('sections')).toBe(0);
    expect(summary.totalLive).toBe(5);
    expect(summary.deletedCount).toBe(1);
    expect(summary.videoFiles).toBe(2);
    expect(summary.rejectedTotal).toBe(3);
    expect(summary.rejected.map((r) => [r.store, r.count])).toEqual([
      ['projects', 1],
      ['sessions', 2],
    ]);
    expect(summary.hasSettings).toBe(true);
    expect(summary.exportedAt).toBe(T);
    expect(summary.isEmpty).toBe(false);
  });

  it('reports an empty backup and a missing export date honestly', () => {
    const parsed = parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, stores: {} }));
    const summary = summarizeBackup(parsed);
    expect(summary.isEmpty).toBe(true);
    expect(summary.totalLive).toBe(0);
    expect(summary.exportedAt).toBeNull();
    expect(summary.hasSettings).toBe(false);
  });

  it('keeps the store order of the app for display', () => {
    const summary = summarizeBackup(parseBackup(backupText({})));
    expect(summary.counts.map((c) => c.store)).toEqual([
      'projects',
      'sources',
      'sections',
      'beatGrids',
      'bookmarks',
      'keyframes',
      'sessions',
      'collections',
    ]);
  });
});

describe('mergeRestoredSettings', () => {
  const local: Settings = {
    ...DEFAULT_SETTINGS,
    language: 'en',
    profile: 'lite',
    cloudSyncEnabled: true,
    voiceCommandsConsent: true,
    camera: { ...DEFAULT_SETTINGS.camera, deviceId: 'local-cam' },
    dismissed: { 'install-hint': true },
  };

  it('takes preferences from the backup', () => {
    const merged = mergeRestoredSettings(local, { language: 'ko', theme: 'light', dailyGoalMin: 25, countInBeats: 8, camera: { facing: 'environment', mirrorPreview: false, recordAudio: true } }, T);
    expect(merged.language).toBe('ko');
    expect(merged.theme).toBe('light');
    expect(merged.dailyGoalMin).toBe(25);
    expect(merged.countInBeats).toBe(8);
    expect(merged.camera.facing).toBe('environment');
    expect(merged.camera.mirrorPreview).toBe(false);
    expect(merged.camera.recordAudio).toBe(true);
    expect(merged.updatedAt).toBe(T);
  });

  it('keeps device-bound choices and consent from this device', () => {
    const merged = mergeRestoredSettings(
      local,
      { profile: 'advanced', cloudSyncEnabled: false, voiceCommandsConsent: false, camera: { facing: 'user', mirrorPreview: true, recordAudio: false, deviceId: 'other-cam' } },
      T,
    );
    expect(merged.profile).toBe('lite');
    expect(merged.cloudSyncEnabled).toBe(true);
    expect(merged.voiceCommandsConsent).toBe(true);
    expect(merged.camera.deviceId).toBe('local-cam');

    const noConsent = mergeRestoredSettings({ ...local, voiceCommandsConsent: false, cloudSyncEnabled: false }, { voiceCommandsConsent: true, cloudSyncEnabled: true }, T);
    expect(noConsent.voiceCommandsConsent).toBe(false);
    expect(noConsent.cloudSyncEnabled).toBe(false);
  });

  it('unions dismissed hints and sanitises junk from the file', () => {
    const merged = mergeRestoredSettings(local, { dismissed: { other: true }, dailyGoalMin: 99_999, theme: 'neon' as never }, T);
    expect(merged.dismissed).toEqual({ 'install-hint': true, other: true });
    expect(merged.dailyGoalMin).toBe(600);
    expect(merged.theme).toBe('system');
  });
});
