'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzeAudioInWorker, isAbortError, mixToMono, type AudioAnalysisResult } from '@/engines/audio';
import { loadBlob } from '@/engines/storage/blob-store';
import { getAnalysis, putAnalysis } from '@/engines/storage/db';
import type { PerformanceProfile, SourceRecord } from '@/lib/types';
import { errorMessage } from '@/lib/util';

/**
 * Waveform + beat analysis of a local source's sound track, computed on this device and cached
 * in IndexedDB (`analyses` store). Never runs for YouTube: the embed gives no access to audio.
 */

export const AUDIO_ANALYSIS_VERSION = 1;

/** Decoding needs the whole file in memory plus its PCM; above this we ask instead of trying. */
const MAX_AUTO_BYTES = 400 * 1024 * 1024;
const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;

export type AnalysisUnavailable = 'youtube' | 'no-audio' | 'missing' | 'too-large';

export type AnalysisState =
  | { status: 'checking' }
  | { status: 'unavailable'; reason: AnalysisUnavailable }
  | { status: 'idle' }
  | { status: 'running'; progress: number }
  | { status: 'failed'; reason: 'decode' | 'other'; detail: string }
  | { status: 'done'; result: AudioAnalysisResult };

function staticUnavailable(record: SourceRecord): AnalysisUnavailable | null {
  if (record.kind === 'youtube') return 'youtube';
  if (record.hasAudio === false) return 'no-audio';
  if (!record.blobKey || record.storage === 'none' || !record.storage) return 'missing';
  if (record.sizeBytes && record.sizeBytes > MAX_BYTES) return 'too-large';
  return null;
}

type AudioContextCtor = typeof AudioContext;

async function decodeChannels(blob: Blob): Promise<{ channels: Float32Array[]; sampleRate: number }> {
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) throw new DecodeError('Web Audio is not available');
  const bytes = await blob.arrayBuffer();
  const ctx = new Ctor();
  try {
    const buffer = await new Promise<AudioBuffer>((resolve, reject) => {
      // Old Safari only supports the callback form; newer browsers return a promise too.
      const maybe = ctx.decodeAudioData(bytes, resolve, (error) => reject(new DecodeError(errorMessage(error))));
      if (maybe && typeof (maybe as Promise<AudioBuffer>).then === 'function') {
        (maybe as Promise<AudioBuffer>).then(resolve, (error: unknown) => reject(new DecodeError(errorMessage(error))));
      }
    });
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c));
    // One mono copy is all the analysis needs, and it is ours to transfer to the worker.
    const mono = channels.length === 1 ? channels[0]!.slice() : mixToMono(channels);
    return { channels: [mono], sampleRate: buffer.sampleRate };
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeError';
  }
}

export function useAudioAnalysis(record: SourceRecord, options: { auto: boolean; profile: PerformanceProfile }) {
  const blocked = staticUnavailable(record);
  const [state, setState] = useState<{ key: string; value: AnalysisState }>({ key: '', value: { status: 'checking' } });
  const key = `${record.id}|${record.blobKey ?? ''}|${record.storage ?? ''}`;
  const abortRef = useRef<AbortController | null>(null);

  const set = useCallback((value: AnalysisState) => setState({ key, value }), [key]);

  const run = useCallback(async () => {
    if (blocked && blocked !== 'too-large') return;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    set({ status: 'running', progress: 0 });
    try {
      const blob = await loadBlob(record.storage, record.blobKey);
      if (!blob) {
        set({ status: 'unavailable', reason: 'missing' });
        return;
      }
      const { channels, sampleRate } = await decodeChannels(blob);
      if (abort.signal.aborted) return;
      let last = 0;
      const result = await analyzeAudioInWorker(channels, sampleRate, {
        signal: abort.signal,
        onProgress: (progress) => {
          // Re-render at most every 2 %.
          if (progress - last >= 0.02 || progress >= 1) {
            last = progress;
            set({ status: 'running', progress });
          }
        },
      });
      await putAnalysis<AudioAnalysisResult>({
        sourceId: record.id,
        projectId: record.projectId,
        kind: 'beats',
        version: AUDIO_ANALYSIS_VERSION,
        data: result,
      }).catch(() => undefined); // A full cache is not a reason to drop the result we have.
      if (!abort.signal.aborted) set({ status: 'done', result });
    } catch (error) {
      if (isAbortError(error) || abort.signal.aborted) {
        set({ status: 'idle' });
        return;
      }
      if (error instanceof DecodeError) set({ status: 'failed', reason: 'decode', detail: error.message });
      else set({ status: 'failed', reason: 'other', detail: errorMessage(error) });
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
    }
  }, [blocked, record.id, record.projectId, record.storage, record.blobKey, set]);

  const cancel = useCallback(() => abortRef.current?.abort(), []);

  // Load the cached result, or start automatically when that is cheap enough for this device.
  useEffect(() => {
    if (blocked) return;
    let cancelled = false;
    void (async () => {
      const cached = await getAnalysis<AudioAnalysisResult>(record.id, 'beats', AUDIO_ANALYSIS_VERSION).catch(() => undefined);
      if (cancelled) return;
      if (cached) {
        set({ status: 'done', result: cached.data });
        return;
      }
      const cheap = (record.sizeBytes ?? 0) <= MAX_AUTO_BYTES && options.profile !== 'lite';
      if (options.auto && cheap) {
        // Let the video start first; decoding competes for the same disk and CPU.
        await new Promise((resolve) => setTimeout(resolve, 1200));
        if (!cancelled) void run();
      } else {
        set({ status: 'idle' });
      }
    })();
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
    // Re-run only when the analysed bytes change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, blocked]);

  let value: AnalysisState;
  if (blocked && blocked !== 'too-large') value = { status: 'unavailable', reason: blocked };
  else if (state.key !== key) value = blocked === 'too-large' ? { status: 'unavailable', reason: 'too-large' } : { status: 'checking' };
  else value = state.value;

  return { state: value, run, cancel };
}
