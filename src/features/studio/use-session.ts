'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { PlaybackController } from '@/engines/playback/controller';
import { PracticeTracker, activeSection, sectionsCoveredBy } from '@/engines/practice/tracker';
import { saveSession } from '@/engines/storage/library';
import type { PracticeMode, PracticeSession, Section } from '@/lib/types';

/**
 * Records what really happened in the studio as a PracticeSession: seconds the video actually
 * played, completed loop passes, rates used, per-section time. Saved periodically, when the page
 * is hidden or closed, and when the studio unmounts. Sessions under 5 s are not stored.
 */

const SAVE_EVERY_MS = 15_000;

export interface SessionApi {
  getActiveSec(): number;
  /** Adds the user's reflection and saves now. Resolves with the saved record, or undefined if too short. */
  finish(selfConfidence: PracticeSession['selfConfidence'], note: string): Promise<PracticeSession | undefined>;
}

export function usePracticeSession(args: {
  controller: PlaybackController | null;
  projectId: string;
  sourceId: string;
  sections: readonly Section[];
  mode: PracticeMode;
}): SessionApi {
  const { controller, projectId, sourceId, sections, mode } = args;
  const trackerRef = useRef<PracticeTracker | null>(null);
  const sectionsRef = useRef(sections);
  useEffect(() => {
    sectionsRef.current = sections;
  });

  // One tracker per (project, source) the studio is showing.
  useEffect(() => {
    const tracker = new PracticeTracker(projectId, sourceId);
    trackerRef.current = tracker;
    const save = () => {
      if (!tracker.isDirty()) return;
      void saveSession(tracker.snapshot()).catch(() => undefined);
    };
    const timer = window.setInterval(save, SAVE_EVERY_MS);
    const onHide = () => {
      if (document.visibilityState === 'hidden') save();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', save);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', save);
      save();
      if (trackerRef.current === tracker) trackerRef.current = null;
    };
  }, [projectId, sourceId]);

  useEffect(() => {
    trackerRef.current?.setMode(mode);
  }, [mode, projectId, sourceId]);

  useEffect(() => {
    if (!controller) return;
    const offFrame = controller.onFrame((timeSec, wallDeltaSec, playing) => {
      const tracker = trackerRef.current;
      if (!tracker || !playing) return;
      const snap = controller.getSnapshot();
      const region = snap.loop.enabled ? snap.loop.region : null;
      const section = activeSection(sectionsRef.current, timeSec, region);
      tracker.onFrame(wallDeltaSec, playing, snap.rate, section?.id ?? null);
    });
    const offPass = controller.on('pass', ({ region }) => {
      const tracker = trackerRef.current;
      if (!tracker) return;
      const covered = sectionsCoveredBy(sectionsRef.current, region).map((section) => section.id);
      tracker.onPass(controller.getSnapshot().rate, covered);
    });
    return () => {
      offFrame();
      offPass();
    };
  }, [controller]);

  const getActiveSec = useCallback(() => trackerRef.current?.activeSec ?? 0, []);

  const finish = useCallback(async (selfConfidence: PracticeSession['selfConfidence'], note: string) => {
    const tracker = trackerRef.current;
    if (!tracker) return undefined;
    tracker.setReflection(selfConfidence, note);
    return saveSession(tracker.snapshot());
  }, []);

  return { getActiveSec, finish };
}
