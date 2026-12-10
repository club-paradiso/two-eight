'use client';

import { ArrowRight, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';
import { ProgressBar, Tag } from '@/components/ui/controls';
import { fmt, useLang, useT } from '@/i18n';
import { formatRate, formatRelative } from '@/lib/format';
import { studioHref } from '@/lib/routes';
import type { ProjectRow, SectionRow } from './progress-data';
import { countText, durationText } from './text';

function SectionItem({ row }: { row: SectionRow }) {
  const t = useT();
  const lang = useLang();
  const { section, history, improvement } = row;
  const facts: string[] = [];
  if (history) {
    facts.push(countText(history.loops, t.progress.loopsOne, t.progress.loopsOther, lang));
    facts.push(durationText(history.activeSec, lang));
    // When the speed went up, the improvement line below already states the top speed.
    if (history.maxRate > 0 && !improvement) facts.push(fmt(t.progress.topSpeed, { rate: formatRate(history.maxRate) }));
  }
  if (section.selfConfidence !== undefined) facts.push(fmt(t.progress.rated, { n: section.selfConfidence }));

  return (
    <li>
      <Link
        href={studioHref(section.projectId, { sectionId: section.id })}
        className="group flex min-h-14 items-center gap-3 py-2.5 pl-6 pr-1 hover:bg-surface"
      >
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">{section.name || t.sectionKind[section.kind]}</span>
            {section.completed ? <Tag tone="success">{t.progress.done}</Tag> : null}
          </p>
          <p className="tnum mt-0.5 text-[13px] leading-5 text-ink-2">
            {history ? facts.join(' · ') : [t.progress.sectionNotPracticed, ...facts].join(' · ')}
          </p>
          {improvement ? (
            <p className="tnum text-[13px] leading-5 text-ink">
              {fmt(t.progress.improved, { from: formatRate(improvement.fromRate), to: formatRate(improvement.toRate), n: improvement.sessions })}
            </p>
          ) : null}
        </div>
        <ArrowRight className="size-4 shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden />
      </Link>
    </li>
  );
}

function ProjectItem({ row, open, nowMs }: { row: ProjectRow; open: boolean; nowMs: number }) {
  const t = useT();
  const lang = useLang();
  const { project, practice, progress, sections } = row;

  return (
    <li className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <div className="min-w-0 flex-1 basis-56">
          <Link href={studioHref(project.id)} className="hit-44 inline-block max-w-full truncate align-top text-[15px] font-semibold leading-6 hover:underline hover:underline-offset-4">
            {project.title || t.common.untitled}
          </Link>
          <p className="text-[13px] leading-5 text-ink-2">
            {fmt(t.progress.lastPracticed, { when: formatRelative(practice.lastPracticedAt, lang, nowMs) })}
          </p>
        </div>
        <p className="tnum flex flex-wrap gap-x-3 text-[13px] leading-6 text-ink-2 sm:pt-0">
          <span className="font-medium text-ink">
            <span className="sr-only">{t.progress.practiceTime}: </span>
            {durationText(practice.totalSec, lang)}
          </span>
          <span>{countText(practice.sessionCount, t.progress.sessionsOne, t.progress.sessionsOther, lang)}</span>
          <span>{countText(practice.loops, t.progress.loopsOne, t.progress.loopsOther, lang)}</span>
        </p>
      </div>

      <div className="mt-2 flex items-center gap-3">
        {progress.ratio !== null ? (
          <>
            <ProgressBar ratio={progress.ratio} label={fmt(t.progress.sectionsDone, { done: progress.completedCount, total: progress.sectionCount })} className="max-w-40" />
            <span className="tnum shrink-0 text-xs leading-4 text-ink-2">
              {fmt(t.progress.sectionsDone, { done: progress.completedCount, total: progress.sectionCount })}
            </span>
          </>
        ) : (
          <span className="text-xs leading-4 text-ink-3">{t.progress.noSections}</span>
        )}
      </div>

      {sections.length > 0 ? (
        <details className="group mt-2" open={open}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
            {fmt(t.progress.sectionsToggle, { n: sections.length })}
          </summary>
          <ul className="divide-y divide-line border-t border-line">
            {sections.map((sectionRow) => (
              <SectionItem key={sectionRow.section.id} row={sectionRow} />
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

export function ProjectBreakdown({ rows, unpracticedCount, nowMs }: { rows: ProjectRow[]; unpracticedCount: number; nowMs: number }) {
  const t = useT();
  const lang = useLang();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <div className="mb-2">
        <h2 id={headingId} className="text-lg font-semibold leading-6">
          {t.progress.projectsTitle}
        </h2>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{t.progress.projectsBody}</p>
      </div>
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((row, index) => (
          <ProjectItem key={row.project.id} row={row} open={index === 0} nowMs={nowMs} />
        ))}
      </ul>
      {unpracticedCount > 0 ? (
        <p className="mt-3 text-[13px] leading-5 text-ink-2">
          {countText(unpracticedCount, t.progress.unpracticedOne, t.progress.unpracticed, lang)}{' '}
          <Link href="/library" className="font-medium text-ink underline underline-offset-4">
            {t.progress.openLibrary}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
