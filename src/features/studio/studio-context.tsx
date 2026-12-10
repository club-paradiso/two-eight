'use client';

import { createContext, useContext } from 'react';
import type { PlaybackController, PlayerSnapshot } from '@/engines/playback/controller';
import type { Metronome } from '@/engines/playback/metronome';
import type { BeatGrid, Bookmark, Project, Section, SourceRecord, ViewState } from '@/lib/types';
import type { AnalysisState } from './use-audio-analysis';
import type { usePlanRunner } from './use-plan';

export type StudioTab = 'sections' | 'counts' | 'practice' | 'view';

export interface StudioContextValue {
  project: Project;
  record: SourceRecord;
  sources: SourceRecord[];
  controller: PlaybackController | null;
  snap: PlayerSnapshot | null;
  sections: Section[];
  grid: BeatGrid | null;
  bookmarks: Bookmark[];
  analysis: { state: AnalysisState; run(): void; cancel(): void };
  metronome: Metronome;
  audioClicks: boolean;
  view: ViewState;
  setView(patch: Partial<ViewState>): void;
  /** Mirror / zoom / rotate may be applied (false for YouTube embeds). */
  canTransform: boolean;
  plan: ReturnType<typeof usePlanRunner>;
  selectedSectionId: string | null;
  setSelectedSectionId(id: string | null): void;
  tab: StudioTab;
  setTab(tab: StudioTab): void;
  loopSection(section: Section): void;
  markHere(): void;
}

export const StudioContext = createContext<StudioContextValue | null>(null);

export function useStudio(): StudioContextValue {
  const value = useContext(StudioContext);
  if (!value) throw new Error('useStudio outside StudioContext');
  return value;
}
