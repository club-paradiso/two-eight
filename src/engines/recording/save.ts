import { isQuotaError } from '@/engines/storage/db';
import { StorageFullError, removeBlob, saveBlob } from '@/engines/storage/blob-store';
import { addSource } from '@/engines/storage/library';
import { probeVideoFile, resolveDuration } from '@/engines/video-source/probe';
import type { SourceRecord } from '@/lib/types';
import { newId } from '@/lib/util';
import { SaveRecordingError } from './errors';
import { exportFileName } from './filename';
import { defaultJournal, type JournalContext, type JournalEntry, type RecordingJournal } from './journal';

/** What `saveRecording` needs: a finished `RecordingResult` or a recovered take. */
export interface SavableRecording {
  blob: Blob;
  mime: string;
  /** null = unknown (a recovered take whose duration could not be read). */
  durationSec: number | null;
  width?: number | null;
  height?: number | null;
  hasAudio?: boolean | null;
  /** Epoch ms when recording started (used for the file name). */
  startedAt?: number;
  journalId?: string | null;
}

export interface SaveRecordingOptions {
  projectId: string;
  referenceSourceId?: string;
  /** recordingTime = referenceTime + alignOffsetSec. */
  alignOffsetSec?: number;
  /** Default 'capture' when an offset is given. */
  alignOrigin?: 'capture' | 'manual' | 'auto';
  /** The saved pixels are already flipped (selfie preview baked in). */
  mirrored: boolean;
  title: string;
  onProgress?: (written: number, total: number) => void;
  signal?: AbortSignal;
}

export interface SaveRecordingDeps {
  /** Reads real size, audio presence and a thumbnail from the file. null skips it (node). */
  probe?: ((blob: Blob) => Promise<{ ok: boolean; width: number; height: number; hasAudio: boolean | null; durationSec: number | null; thumbnail?: string }>) | null;
  journal?: RecordingJournal | null;
}

function defaultProbe(): SaveRecordingDeps['probe'] {
  if (typeof document === 'undefined') return null;
  return (blob) => probeVideoFile(blob, { thumbnail: true, checkEnd: false, timeoutMs: 10_000 });
}

function positive(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Stores the take's bytes (OPFS, else IndexedDB) and adds a `recording` / `practice` source to
 * the project. On any failure the stored bytes are removed again. Quota problems reject with
 * `SaveRecordingError('storage-full')`. The crash-journal copy is removed once saved.
 */
export async function saveRecording(result: SavableRecording, options: SaveRecordingOptions, deps: SaveRecordingDeps = {}): Promise<SourceRecord> {
  if (!result.blob || result.blob.size === 0) throw new SaveRecordingError('empty', 'The recording is empty.');
  const probe = deps.probe !== undefined ? deps.probe : defaultProbe();
  const journal = deps.journal !== undefined ? deps.journal : defaultJournal();
  const id = newId();
  const blobKey = `rec-${id}`;
  let saved: Awaited<ReturnType<typeof saveBlob>> | null = null;
  try {
    let fileInfo: Awaited<ReturnType<NonNullable<SaveRecordingDeps['probe']>>> | null = null;
    if (probe) {
      try {
        fileInfo = await probe(result.blob);
      } catch {
        fileInfo = null;
      }
      if (fileInfo && !fileInfo.ok) fileInfo = null;
    }
    saved = await saveBlob(blobKey, result.blob, options.onProgress, options.signal);
    const startedAt = result.startedAt ?? Date.now();
    const hasOffset = typeof options.alignOffsetSec === 'number' && Number.isFinite(options.alignOffsetSec);
    const source = await addSource({
      id,
      projectId: options.projectId,
      kind: 'recording',
      role: 'practice',
      title: options.title,
      fileName: exportFileName(options.title, startedAt, result.mime),
      mime: result.mime,
      sizeBytes: result.blob.size,
      lastModified: startedAt,
      storage: saved.location,
      blobKey: saved.key,
      durationSec: positive(result.durationSec) ?? positive(fileInfo?.durationSec),
      // The file's own size wins over the camera settings (mobile rotation).
      width: positive(fileInfo?.width) ?? positive(result.width),
      height: positive(fileInfo?.height) ?? positive(result.height),
      hasAudio: fileInfo?.hasAudio ?? result.hasAudio ?? null,
      thumbnailUrl: fileInfo?.thumbnail,
      referenceSourceId: options.referenceSourceId,
      alignOffsetSec: hasOffset ? options.alignOffsetSec : undefined,
      alignOrigin: hasOffset ? (options.alignOrigin ?? 'capture') : undefined,
      recordedMirrored: options.mirrored,
    });
    if (result.journalId && journal) await journal.discard(result.journalId).catch(() => undefined);
    return source;
  } catch (error) {
    if (saved) await removeBlob(saved.location, saved.key);
    else {
      await removeBlob('opfs', blobKey).catch(() => undefined);
      await removeBlob('idb', blobKey).catch(() => undefined);
    }
    if (error instanceof SaveRecordingError) throw error;
    if (error instanceof StorageFullError || isQuotaError(error)) {
      throw new SaveRecordingError('storage-full', 'Not enough storage space to save the recording.', error);
    }
    if (error instanceof DOMException && error.name === 'AbortError') throw new SaveRecordingError('aborted', 'Saving was cancelled.', error);
    throw new SaveRecordingError('unknown', error instanceof Error ? error.message : String(error), error);
  }
}

/** Throws a finished take away (removes its crash-journal copy). */
export async function discardRecording(result: Pick<SavableRecording, 'journalId'>, journal: RecordingJournal | null = defaultJournal()): Promise<void> {
  if (result.journalId && journal) await journal.discard(result.journalId).catch(() => undefined);
}

export interface RecoveredRecording extends SavableRecording {
  journalId: string;
  bytes: number;
  context: JournalContext;
  entry: JournalEntry;
}

/**
 * Rebuilds an interrupted take from the crash journal. Its duration is read from the file
 * when the browser can (null otherwise). Pass it to `saveRecording` (with `entry.context`)
 * or to `discardRecording`.
 */
export async function recoverRecording(
  journalId: string,
  deps: { journal?: RecordingJournal | null; resolveDuration?: ((blob: Blob) => Promise<number | null>) | null } = {},
): Promise<RecoveredRecording | null> {
  const journal = deps.journal !== undefined ? deps.journal : defaultJournal();
  if (!journal) return null;
  const assembled = await journal.assemble(journalId);
  if (!assembled) return null;
  const read = deps.resolveDuration !== undefined ? deps.resolveDuration : typeof document !== 'undefined' ? resolveDuration : null;
  let durationSec: number | null = null;
  if (read) {
    try {
      durationSec = await read(assembled.blob);
    } catch {
      durationSec = null;
    }
  }
  const { entry, blob } = assembled;
  return {
    blob,
    mime: entry.mime,
    durationSec,
    width: entry.context.width ?? null,
    height: entry.context.height ?? null,
    hasAudio: entry.context.hasAudio ?? null,
    startedAt: entry.startedAt,
    journalId,
    bytes: blob.size,
    context: entry.context,
    entry,
  };
}
