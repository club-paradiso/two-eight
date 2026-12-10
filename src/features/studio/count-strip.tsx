'use client';

import clsx from 'clsx';
import { useState } from 'react';
import { countAtTime, type CountPosition } from '@/engines/counts/grid';
import { fmt, useT } from '@/i18n';
import { useStudio } from './studio-context';
import { useFrame } from './use-player';

/**
 * The "Two-Eight" display: two rows of eight counts (a pair of eights), the active count lit.
 * Driven by the playhead; React re-renders only when the count changes.
 */
export function CountStrip({ compact = false }: { compact?: boolean }) {
  const { controller, grid, setTab } = useStudio();
  const t = useT();
  const [pos, setPos] = useState<Pick<CountPosition, 'beatIndex' | 'count' | 'phraseIndex' | 'pairRow' | 'bpm'> | null>(null);

  useFrame(controller, (timeSec) => {
    if (!grid) {
      if (pos !== null) setPos(null);
      return;
    }
    const next = countAtTime(grid, timeSec);
    if (pos && pos.beatIndex === next.beatIndex && pos.bpm === next.bpm) return;
    setPos({ beatIndex: next.beatIndex, count: next.count, phraseIndex: next.phraseIndex, pairRow: next.pairRow, bpm: next.bpm });
  });

  if (!grid) {
    return (
      <div className={clsx('flex items-center justify-between gap-3 border-y border-line px-3', compact ? 'h-10' : 'h-12')}>
        <p className="text-[13px] text-ink-3">{t.studio.counts.none}</p>
        <button type="button" className="hit-44 text-[13px] font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline" onClick={() => setTab('counts')}>
          {t.studio.counts.set}
        </button>
      </div>
    );
  }

  const phraseLen = grid.countsPerPhrase;
  const beforeAnchor = pos !== null && pos.beatIndex < 0;
  const label = pos
    ? beforeAnchor
      ? t.studio.counts.pickup
      : fmt(t.studio.counts.phrase, { n: pos.phraseIndex + 1 })
    : '';

  return (
    <div className={clsx('flex items-center gap-3 border-y border-line px-3', compact ? 'py-1' : 'py-2')} data-testid="count-strip">
      <div
        className="grid flex-1 grid-cols-8 gap-1"
        role="img"
        aria-label={pos && !beforeAnchor ? fmt(t.studio.counts.aria, { count: pos.count, phrase: pos.phraseIndex + 1 }) : t.studio.counts.title}
      >
        {[0, 1].map((row) =>
          Array.from({ length: Math.min(phraseLen, 8) }, (_, i) => {
            const count = i + 1;
            const active = pos !== null && pos.pairRow === row && pos.count === count;
            return (
              <span
                key={`${row}-${count}`}
                className={clsx(
                  'tnum flex items-center justify-center rounded-sm font-semibold transition-colors duration-75',
                  compact ? 'h-5 text-[11px]' : 'h-7 text-[13px]',
                  active ? 'bg-accent text-accent-ink' : count === 1 || count === 5 ? 'bg-surface-2 text-ink-2' : 'bg-surface text-ink-3',
                )}
              >
                {count}
              </span>
            );
          }),
        )}
      </div>
      <div className="w-20 shrink-0 text-right">
        <p className="tnum text-2xl font-semibold leading-none" aria-hidden>
          {pos && !beforeAnchor ? pos.count : '–'}
        </p>
        <p className="mt-1 truncate text-[11px] text-ink-3">
          {label}
          {pos && !compact ? ` · ${Math.round(pos.bpm * 10) / 10}` : ''}
        </p>
      </div>
    </div>
  );
}
