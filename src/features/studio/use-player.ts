'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PlaybackController, type PlayerSnapshot } from '@/engines/playback/controller';
import { loadBlob } from '@/engines/storage/blob-store';
import { CloudCopyNotOwnedError, CloudSignedOutError } from '@/engines/sync/controller';
import { getCloudSync } from '@/hooks/use-cloud-sync';
import { HtmlVideoSource } from '@/engines/video-source/local';
import type { VideoSource } from '@/engines/video-source/types';
import { YouTubeSource } from '@/engines/video-source/youtube';
import type { Language, SourceRecord } from '@/lib/types';

/**
 * Owns the lifetime of one VideoSource + PlaybackController for the active source record.
 *
 * `missing` means the record exists but its bytes are not on this device (backup restored on
 * a new phone, cloud-only video, storage evicted). The studio then offers to re-link the file.
 */

export type PlayerPhase = 'loading' | 'ready' | 'missing';

/** Why a video whose bytes are not here could not be streamed from its cloud copy either. */
export type CloudIssue = 'signed-out' | 'other-account' | 'unreachable';

interface PlayerState {
  key: string;
  phase: PlayerPhase;
  controller: PlaybackController | null;
  /** Set with phase 'missing' when the source has a cloud copy that could not be played. */
  cloudIssue?: CloudIssue;
}

function recordKey(record: SourceRecord): string {
  return [record.id, record.kind, record.storage ?? '', record.blobKey ?? '', record.youtubeId ?? '', record.cloudPath ?? ''].join('|');
}

export interface PlayerOptions {
  language: Language;
  defaultRate: number;
  preservePitch: boolean;
}

export function useStudioPlayer(record: SourceRecord, mountEl: HTMLElement | null, options: PlayerOptions) {
  const key = recordKey(record);
  const [state, setState] = useState<PlayerState>({ key: '', phase: 'loading', controller: null });
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    if (!mountEl) return;
    let cancelled = false;
    let controller: PlaybackController | null = null;

    const start = async () => {
      let source: VideoSource;
      if (record.kind === 'youtube') {
        if (!record.youtubeId) {
          setState({ key, phase: 'missing', controller: null });
          return;
        }
        source = new YouTubeSource({ videoId: record.youtubeId, language: optionsRef.current.language });
      } else {
        let blob: Blob | null = null;
        try {
          blob = await loadBlob(record.storage, record.blobKey);
        } catch {
          blob = null;
        }
        if (cancelled) return;
        const cloud = !blob && record.cloudPath ? getCloudSync() : null;
        if (blob) {
          source = new HtmlVideoSource({
            kind: record.kind === 'recording' ? 'recording' : 'local',
            blob,
            knownDurationSec: record.durationSec,
          });
        } else if (cloud) {
          // Not on this device, but the signed-in account has a copy: stream it through a signed link.
          let url: string;
          try {
            url = await cloud.playbackUrl(record.id);
          } catch (error) {
            if (cancelled) return;
            const cloudIssue: CloudIssue =
              error instanceof CloudSignedOutError ? 'signed-out' : error instanceof CloudCopyNotOwnedError ? 'other-account' : 'unreachable';
            setState({ key, phase: 'missing', controller: null, cloudIssue });
            return;
          }
          if (cancelled) return;
          source = new HtmlVideoSource({ kind: 'cloud', url, knownDurationSec: record.durationSec });
        } else {
          setState({ key, phase: 'missing', controller: null });
          return;
        }
      }
      controller = new PlaybackController(source);
      setState({ key, phase: 'ready', controller });
      try {
        await source.mount(mountEl);
      } catch {
        // The error is already in the controller snapshot (source emitted it); the stage shows it.
        return;
      }
      if (cancelled) return;
      const { defaultRate, preservePitch } = optionsRef.current;
      controller.setPreservePitch(preservePitch);
      if (defaultRate !== 1) controller.setRate(defaultRate);
    };

    void start();

    return () => {
      cancelled = true;
      controller?.destroy();
      mountEl.replaceChildren();
    };
    // `key` captures every field of the record that changes what is played.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, mountEl]);

  const current: PlayerState = state.key === key ? state : { key, phase: 'loading', controller: null };
  return current;
}

const noopSubscribe = () => () => {};
const getNull = () => null;

export function usePlayerSnapshot(controller: PlaybackController | null): PlayerSnapshot | null {
  return useSyncExternalStore(
    controller ? controller.subscribe : noopSubscribe,
    controller ? controller.getSnapshot : getNull,
    getNull,
  );
}

/** Registers a per-frame callback; the latest closure is always used. */
export function useFrame(
  controller: PlaybackController | null,
  callback: (timeSec: number, wallDeltaSec: number, playing: boolean) => void,
): void {
  const ref = useRef(callback);
  useEffect(() => {
    ref.current = callback;
  });
  useEffect(() => {
    if (!controller) return;
    const off = controller.onFrame((t, d, p) => ref.current(t, d, p));
    // Paint once immediately so a paused player shows the right position.
    ref.current(controller.getTime(), 0, controller.getSnapshot().status === 'playing');
    return off;
  }, [controller]);
}
