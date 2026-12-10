/**
 * Pose sequences cached in IndexedDB (`analyses` store, kind 'pose', one record per source).
 *
 * Typed arrays are structured-cloneable, so the `PoseSequence` is stored as-is (no base64/JSON):
 * a 3-minute reference at 12 fps is ~2 MB. Builder/slice outputs are exactly sized, so no
 * oversized ArrayBuffers are stored.
 *
 * A cached record satisfies a request when: same cache version, same sampleFps, same model
 * (or 'full' cached for a 'lite' request), and the cached range covers the requested range
 * (half a sample of tolerance). A larger cached range is sliced to the request.
 * Because the store keeps ONE pose record per source, `cachePoses` replaces any previous one;
 * callers that analyse sections should prefer caching the whole video.
 */
import { getAnalysis, putAnalysis } from '@/engines/storage/db';
import { slicePoseSequence, validatePoseSequence } from './sequence';
import type { PoseModel, PoseSequence } from './types';

/** Bump when the analysis pipeline changes in a way that invalidates stored sequences. */
export const POSE_CACHE_VERSION = 1;

export interface PoseCacheParams {
  model: PoseModel;
  sampleFps: number;
  startSec: number;
  /** Exclusive end of the analysed range, already clamped to the duration. */
  endSec: number;
  runningMode?: 'VIDEO' | 'IMAGE';
}

function readParams(raw: Record<string, unknown> | undefined): PoseCacheParams | null {
  if (!raw) return null;
  const { model, sampleFps, startSec, endSec, runningMode } = raw;
  if ((model !== 'lite' && model !== 'full') || typeof sampleFps !== 'number' || typeof startSec !== 'number' || typeof endSec !== 'number') {
    return null;
  }
  return { model, sampleFps, startSec, endSec, runningMode: runningMode === 'IMAGE' ? 'IMAGE' : runningMode === 'VIDEO' ? 'VIDEO' : undefined };
}

/** Whether a cached analysis with `cached` params can answer a request for `wanted`. */
export function cacheSatisfies(cached: PoseCacheParams, wanted: PoseCacheParams): boolean {
  if (Math.abs(cached.sampleFps - wanted.sampleFps) > 1e-6) return false;
  if (cached.model !== wanted.model && !(cached.model === 'full' && wanted.model === 'lite')) return false;
  if (wanted.runningMode && cached.runningMode && wanted.runningMode !== cached.runningMode) return false;
  const tolerance = 0.5 / wanted.sampleFps;
  return cached.startSec <= wanted.startSec + tolerance && cached.endSec >= wanted.endSec - tolerance;
}

export async function getCachedPoses(sourceId: string, params: PoseCacheParams): Promise<PoseSequence | null> {
  const record = await getAnalysis<PoseSequence>(sourceId, 'pose', POSE_CACHE_VERSION);
  if (!record) return null;
  const cached = readParams(record.params);
  if (!cached || !cacheSatisfies(cached, params)) return null;
  if (validatePoseSequence(record.data) !== null) return null;
  const exact = Math.abs(cached.startSec - params.startSec) < 1e-6 && Math.abs(cached.endSec - params.endSec) < 1e-6;
  return exact ? record.data : slicePoseSequence(record.data, params.startSec, params.endSec);
}

export async function cachePoses(sourceId: string, projectId: string, params: PoseCacheParams, seq: PoseSequence): Promise<void> {
  const problem = validatePoseSequence(seq);
  if (problem) throw new TypeError(`Refusing to cache an invalid pose sequence: ${problem}`);
  await putAnalysis<PoseSequence>({
    sourceId,
    projectId,
    kind: 'pose',
    version: POSE_CACHE_VERSION,
    params: { ...params },
    data: seq,
  });
}
