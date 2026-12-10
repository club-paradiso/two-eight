'use client';

import { useEffect, useRef } from 'react';
import { stepByCounts } from '@/engines/counts/grid';
import type { PlaybackController } from '@/engines/playback/controller';
import type { BeatGrid } from '@/lib/types';

export interface ShortcutHandlers {
  controller: PlaybackController | null;
  grid: BeatGrid | null;
  canTransform: boolean;
  frameStep: boolean;
  toggleMirror(): void;
  toggleFullscreen(): void;
  markHere(): void;
  showHelp(): void;
  onMarkBInvalid(): void;
}

/** True when the key press belongs to a text field, a control that uses arrows itself, or an open dialog. */
function ignoreTarget(event: KeyboardEvent): boolean {
  const el = event.target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return true;
  // Sliders (timeline, volume) handle their own arrow keys.
  if (el.closest('[role="slider"]') && event.key.startsWith('Arrow')) return true;
  return false;
}

/**
 * Studio keyboard shortcuts. Keys follow common video-player habits (Space/K, J/L, arrows)
 * plus A / B for loop points. The list is shown in the "?" dialog.
 */
export function useStudioShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (ignoreTarget(event)) return;
      const h = ref.current;
      const c = h.controller;
      const key = event.key;
      const consume = () => event.preventDefault();

      if (key === '?') {
        consume();
        h.showHelp();
        return;
      }
      if (!c) return;
      // Space on a focused button activates that button instead.
      if (key === ' ' && (event.target as HTMLElement | null)?.closest('button,a,[role="button"],[role="radio"],[role="switch"],[role="tab"]')) return;

      switch (key) {
        case ' ':
        case 'k':
        case 'K':
          consume();
          c.toggle();
          return;
        case 'ArrowLeft':
        case 'ArrowRight': {
          consume();
          const dir = key === 'ArrowLeft' ? -1 : 1;
          if (event.shiftKey) {
            if (h.grid) c.seek(stepByCounts(h.grid, c.getTime(), dir));
            else c.seekBy(dir * 5);
          } else c.seekBy(dir);
          return;
        }
        case 'j':
        case 'J':
          consume();
          c.seekBy(-5);
          return;
        case 'l':
        case 'L':
          consume();
          c.seekBy(5);
          return;
        case ',':
        case '.':
          if (!h.frameStep) return;
          consume();
          c.stepFrames(key === ',' ? -1 : 1);
          return;
        case '[':
        case ']':
          consume();
          c.nudgeRate(key === '[' ? -1 : 1);
          return;
        case '0':
          consume();
          c.setRate(1);
          return;
        case 'a':
        case 'A':
          consume();
          c.markA();
          return;
        case 'b':
        case 'B':
          consume();
          if (!c.markB()) h.onMarkBInvalid();
          return;
        case 'x':
        case 'X':
          consume();
          c.clearLoop();
          return;
        case '\\':
          consume();
          c.setLoopEnabled(!c.getSnapshot().loop.enabled);
          return;
        case 'm':
        case 'M':
          if (!h.canTransform) return;
          consume();
          h.toggleMirror();
          return;
        case 'f':
        case 'F':
          consume();
          h.toggleFullscreen();
          return;
        case 'n':
        case 'N':
          consume();
          h.markHere();
          return;
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export const SHORTCUT_LIST = [
  { keys: ['Space', 'K'], action: 'playPause' },
  { keys: ['←', '→'], action: 'seek' },
  { keys: ['Shift ←', 'Shift →'], action: 'seekCount' },
  { keys: ['J', 'L'], action: 'seekFar' },
  { keys: [',', '.'], action: 'frame' },
  { keys: ['[', ']'], action: 'speed' },
  { keys: ['0'], action: 'speedReset' },
  { keys: ['A'], action: 'markA' },
  { keys: ['B'], action: 'markB' },
  { keys: ['\\'], action: 'loop' },
  { keys: ['X'], action: 'clear' },
  { keys: ['M'], action: 'mirror' },
  { keys: ['F'], action: 'fullscreen' },
  { keys: ['N'], action: 'mark' },
  { keys: ['?'], action: 'help' },
] as const;
