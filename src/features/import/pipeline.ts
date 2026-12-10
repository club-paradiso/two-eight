'use client';

import { requestPersistence, saveBlob, estimateStorage, removeBlob, storagePressure, StorageFullError } from '@/engines/storage/blob-store';
import { getRecord, isQuotaError } from '@/engines/storage/db';
import { addSource, createProject, deleteProject } from '@/engines/storage/library';
import { looksLikeVideo, MAX_IMPORT_BYTES, probeVideoFile, type ProbeWarning } from '@/engines/video-source/probe';
import type { SourceErrorCode } from '@/engines/video-source/types';
import { youTubeThumbnail } from '@/engines/video-source/youtube-url';
import type { Project, SourceRecord, SourceRole } from '@/lib/types';
import { newId } from '@/lib/util';

/**
 * Import of a personal video: check it really plays here, keep an exact copy of the
 * original bytes on this device (no re-encoding), then create the project/source records.
 * Nothing is uploaded anywhere.
 */

export type ImportErrorCode =
  | 'not-video'
  | 'empty'
  | 'too-large'
  | 'unsupported'
  | 'damaged'
  | 'storage-full'
  | 'storage-unavailable'
  | 'project-missing'
  | 'cancelled'
  | 'unknown';

export class ImportError extends Error {
  constructor(
    readonly code: ImportErrorCode,
    readonly detail?: string,
  ) {
    super(detail ?? code);
    this.name = 'ImportError';
  }
}

export type ImportPhase = 'checking' | 'saving' | 'done';

export interface ImportProgress {
  phase: ImportPhase;
  /** 0..1 within the saving phase. */
  ratio: number;
}

export interface ImportedVideo {
  project: Project;
  source: SourceRecord;
  warnings: ProbeWarning[];
  /** The browser was asked to keep our storage; null = the API is not there. */
  persisted: boolean | null;
}

export interface LocalImportOptions {
  /** Add to this project instead of creating a new one. */
  projectId?: string;
  role?: SourceRole;
  onProgress?: (progress: ImportProgress) => void;
  signal?: AbortSignal;
}

/** "my_dance-practice.final.MOV" → "my dance-practice.final" */
export function titleFromFileName(name: string): string {
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, '');
  const spaced = base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (spaced || name).slice(0, 120);
}

function probeErrorToImport(code: SourceErrorCode | undefined): ImportErrorCode {
  switch (code) {
    case 'decode':
      return 'damaged';
    case 'unsupported':
      return 'unsupported';
    default:
      return 'unsupported';
  }
}

let persistenceAsked = false;

export async function importLocalVideo(file: File, options: LocalImportOptions = {}): Promise<ImportedVideo> {
  const { signal, onProgress } = options;
  const throwIfAborted = () => {
    if (signal?.aborted) throw new ImportError('cancelled');
  };

  if (!looksLikeVideo(file)) throw new ImportError('not-video', `${file.type || 'no type'} · ${file.name}`);
  if (file.size === 0) throw new ImportError('empty');
  if (file.size > MAX_IMPORT_BYTES) throw new ImportError('too-large');

  onProgress?.({ phase: 'checking', ratio: 0 });
  const probe = await probeVideoFile(file, { signal, thumbnail: true });
  throwIfAborted();
  if (!probe.ok) throw new ImportError(probeErrorToImport(probe.error?.code), probe.error?.detail);

  const estimate = await estimateStorage();
  if (storagePressure(estimate, file.size) === 'critical' && estimate.quotaBytes !== null && estimate.usageBytes !== null) {
    if (estimate.quotaBytes - estimate.usageBytes < file.size) throw new ImportError('storage-full');
  }

  let project: Project | undefined;
  let createdProject = false;
  if (options.projectId) {
    project = await getRecord('projects', options.projectId);
    if (!project) throw new ImportError('project-missing');
  }

  const blobKey = `media-${newId()}`;
  let saved: Awaited<ReturnType<typeof saveBlob>> | null = null;
  try {
    onProgress?.({ phase: 'saving', ratio: 0 });
    saved = await saveBlob(blobKey, file, (written, total) => onProgress?.({ phase: 'saving', ratio: total > 0 ? written / total : 0 }), signal);
    throwIfAborted();

    if (!project) {
      project = await createProject({ title: titleFromFileName(file.name) });
      createdProject = true;
    }
    const source = await addSource({
      projectId: project.id,
      kind: 'local',
      role: options.role ?? 'reference',
      title: titleFromFileName(file.name),
      fileName: file.name.slice(0, 260),
      mime: file.type || undefined,
      sizeBytes: file.size,
      lastModified: Number.isFinite(file.lastModified) ? file.lastModified : undefined,
      storage: saved.location,
      blobKey: saved.key,
      durationSec: probe.durationSec ?? undefined,
      width: probe.width,
      height: probe.height,
      hasAudio: probe.hasAudio,
      thumbnailUrl: probe.thumbnail,
    });

    let persisted: boolean | null = null;
    if (!persistenceAsked) {
      persistenceAsked = true;
      persisted = await requestPersistence();
    }
    onProgress?.({ phase: 'done', ratio: 1 });
    const fresh = (await getRecord('projects', project.id)) ?? project;
    return { project: fresh, source, warnings: probe.warnings, persisted };
  } catch (error) {
    // Leave nothing half-made behind.
    if (saved) await removeBlob(saved.location, saved.key);
    else {
      // An interrupted write may have left a partial file in either backend.
      await removeBlob('opfs', blobKey).catch(() => undefined);
      await removeBlob('idb', blobKey).catch(() => undefined);
    }
    if (createdProject && project) await deleteProject(project.id).catch(() => undefined);
    if (error instanceof ImportError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') throw new ImportError('cancelled');
    if (error instanceof StorageFullError || isQuotaError(error)) throw new ImportError('storage-full');
    throw new ImportError('unknown', error instanceof Error ? error.message : String(error));
  }
}

export interface YouTubeImportInput {
  videoId: string;
  title: string;
  channel?: string | null;
  projectId?: string;
  role?: SourceRole;
}

export async function importYouTubeVideo(input: YouTubeImportInput): Promise<{ project: Project; source: SourceRecord }> {
  const title = input.title.trim().slice(0, 200) || input.videoId;
  let project: Project | undefined;
  if (input.projectId) {
    project = await getRecord('projects', input.projectId);
    if (!project) throw new ImportError('project-missing');
  } else {
    project = await createProject({ title });
  }
  const source = await addSource({
    projectId: project.id,
    kind: 'youtube',
    role: input.role ?? 'reference',
    title,
    youtubeId: input.videoId,
    youtubeChannel: input.channel?.trim().slice(0, 200) || undefined,
    thumbnailUrl: youTubeThumbnail(input.videoId),
    storage: 'none',
  });
  const fresh = (await getRecord('projects', project.id)) ?? project;
  return { project: fresh, source };
}
