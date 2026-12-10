'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';
import type { ReviewSuggestion, SectionHistory } from '@/engines/practice/insights';
import { fmt, useLang, useT } from '@/i18n';
import { formatRate, formatRelative } from '@/lib/format';
import { studioHref } from '@/lib/routes';
import type { Project, Section } from '@/lib/types';
import { countText } from './text';

/** The main reason, then the other measured facts behind it. */
function useEvidence(suggestion: ReviewSuggestion, history: SectionHistory | undefined, nowMs: number): { reason: string; facts: string[] } {
  const t = useT();
  const lang = useLang();
  const e = suggestion.evidence;
  const facts: string[] = [];
  let reason: string;
  switch (suggestion.reason) {
    case 'low-confidence':
      reason = fmt(t.progress.reason['low-confidence'], { n: e.selfConfidence ?? 0 });
      if (history) facts.push(fmt(t.progress.evidenceLastPracticed, { when: formatRelative(history.lastPracticedAt, lang, nowMs) }));
      break;
    case 'not-recent':
      reason = fmt(t.progress.reason['not-recent'], { n: e.daysSince ?? 0 });
      if (e.maxRate !== undefined && e.maxRate > 0) facts.push(fmt(t.progress.evidenceTopSpeed, { rate: formatRate(e.maxRate) }));
      break;
    case 'never-full-speed':
      reason = fmt(t.progress.reason['never-full-speed'], { rate: formatRate(e.maxRate ?? 0) });
      break;
    case 'not-started':
      reason = t.progress.reason['not-started'];
      break;
  }
  if (e.loops !== undefined && e.loops > 0) facts.push(countText(e.loops, t.progress.loopsOne, t.progress.loopsOther, lang));
  return { reason, facts };
}

function ReviewItem({
  suggestion,
  section,
  project,
  history,
  nowMs,
}: {
  suggestion: ReviewSuggestion;
  section: Section;
  project: Project;
  history: SectionHistory | undefined;
  nowMs: number;
}) {
  const t = useT();
  const { reason, facts } = useEvidence(suggestion, history, nowMs);
  return (
    <li>
      <Link href={studioHref(project.id, { sectionId: section.id })} className="group flex min-h-14 items-center gap-3 py-2.5 pr-1 hover:bg-surface">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">
            {section.name || t.sectionKind[section.kind]}
            <span className="font-normal text-ink-3"> · {project.title || t.common.untitled}</span>
          </p>
          <p className="tnum text-[13px] leading-5 text-ink-2">{[reason, ...facts].join(' · ')}</p>
        </div>
        <ArrowRight className="size-4 shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden />
      </Link>
    </li>
  );
}

export function ReviewList({
  suggestions,
  sectionById,
  projectById,
  history,
  nowMs,
}: {
  suggestions: ReviewSuggestion[];
  sectionById: ReadonlyMap<string, Section>;
  projectById: ReadonlyMap<string, Project>;
  history: ReadonlyMap<string, SectionHistory>;
  nowMs: number;
}) {
  const t = useT();
  const headingId = useId();
  const items = suggestions.flatMap((suggestion) => {
    const section = sectionById.get(suggestion.sectionId);
    const project = projectById.get(suggestion.projectId);
    return section && project ? [{ suggestion, section, project }] : [];
  });
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="mb-2">
        <h2 id={headingId} className="text-lg font-semibold leading-6">
          {t.progress.reviewTitle}
        </h2>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{t.progress.reviewBody}</p>
      </div>
      {items.length === 0 ? (
        <p className="border-y border-line py-4 text-[13px] leading-5 text-ink-2">{t.progress.reviewEmpty}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {items.map(({ suggestion, section, project }) => (
            <ReviewItem
              key={suggestion.sectionId}
              suggestion={suggestion}
              section={section}
              project={project}
              history={history.get(section.id)}
              nowMs={nowMs}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
