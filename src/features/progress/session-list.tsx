'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fmt, useLang, useT } from '@/i18n';
import type { PracticeSession, Project } from '@/lib/types';
import { countText, durationText, sessionTimeText } from './text';

const INITIAL = 8;

export function SessionList({
  sessions,
  projectById,
  nowMs,
}: {
  /** Newest first. */
  sessions: PracticeSession[];
  projectById: ReadonlyMap<string, Project>;
  nowMs: number;
}) {
  const t = useT();
  const lang = useLang();
  const headingId = useId();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? sessions : sessions.slice(0, INITIAL);

  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-2 text-lg font-semibold leading-6">
        {t.progress.recentTitle}
      </h2>
      <ul id={listId} className="divide-y divide-line border-y border-line">
        {visible.map((session) => {
          const project = projectById.get(session.projectId);
          const details = [
            t.progress.mode[session.mode] ?? session.mode,
            countText(session.loopsCompleted, t.progress.loopsOne, t.progress.loopsOther, lang),
          ];
          if (session.selfConfidence !== undefined) details.push(fmt(t.progress.felt, { n: session.selfConfidence }));
          return (
            <li key={session.id} className="flex gap-4 py-3">
              <div className="min-w-0 flex-1 sm:grid sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
                <p className="tnum text-[13px] leading-5 text-ink-2">
                  <time dateTime={new Date(session.startedAt).toISOString()}>{sessionTimeText(session.startedAt, lang, nowMs)}</time>
                </p>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium leading-5">{project ? project.title || t.common.untitled : t.progress.removedProject}</p>
                  <p className="tnum text-[13px] leading-5 text-ink-2">{details.join(' · ')}</p>
                  {session.note ? <p className="mt-1 whitespace-pre-line text-[13px] leading-5 text-ink-2">{session.note}</p> : null}
                </div>
              </div>
              <p className="tnum shrink-0 text-sm font-medium leading-5">
                <span className="sr-only">{t.progress.practiceTime}: </span>
                {durationText(session.activeSec, lang)}
              </p>
            </li>
          );
        })}
      </ul>
      {sessions.length > INITIAL ? (
        <Button variant="ghost" size="md" className="mt-2 -ml-3.5 coarse:h-11" aria-controls={listId} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? t.progress.showFewer : fmt(t.progress.showAll, { n: sessions.length })}
        </Button>
      ) : null}
    </section>
  );
}
