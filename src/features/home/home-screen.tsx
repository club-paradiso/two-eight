'use client';

import { ArrowRight, Flame, Play, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMemo } from 'react';
import { ProjectThumb } from '@/components/project-thumb';
import { Page } from '@/components/shell/app-shell';
import { LinkButton } from '@/components/ui/button';
import { ProgressBar, SectionHeading, Tag } from '@/components/ui/controls';
import { goalProgress, practiceTotals, projectProgress, reviewSuggestions, type ReviewSuggestion } from '@/engines/practice/insights';
import { listRecords } from '@/engines/storage/db';
import { useNow } from '@/hooks/use-env';
import { useLiveQuery } from '@/hooks/use-live-query';
import { fmt, useLang, useT } from '@/i18n';
import { formatDate, formatDuration, formatRate, formatRelative } from '@/lib/format';
import { studioHref } from '@/lib/routes';
import type { Project, Section } from '@/lib/types';
import { groupBy } from '@/lib/util';
import { useSettings } from '@/stores/settings';
import { InstallHint } from './install-hint';

function Goal({ label, doneSec, goalMin }: { label: string; doneSec: number; goalMin: number }) {
  const t = useT();
  const lang = useLang();
  const progress = goalProgress(doneSec, goalMin);
  return (
    <div className="min-w-0 flex-1">
      <p className="text-[13px] text-ink-2">{label}</p>
      <p className="tnum mt-1 text-2xl font-semibold leading-8 tracking-tight">{formatDuration(doneSec, lang)}</p>
      {progress ? (
        <>
          <ProgressBar ratio={progress.ratio} label={label} className="mt-2" />
          <p className="tnum mt-1.5 text-xs text-ink-3">
            {progress.met ? t.home.goalMet : fmt(t.home.goalOf, { done: formatDuration(doneSec, lang), goal: formatDuration(goalMin * 60, lang) })}
          </p>
        </>
      ) : (
        <p className="mt-2 text-xs text-ink-3">
          {t.home.noGoal} ·{' '}
          <Link href="/settings#goals" className="underline underline-offset-2 hover:text-ink">
            {t.home.setGoal}
          </Link>
        </p>
      )}
    </div>
  );
}

function reasonText(t: ReturnType<typeof useT>, suggestion: ReviewSuggestion): string {
  const e = suggestion.evidence;
  switch (suggestion.reason) {
    case 'low-confidence':
      return fmt(t.home.reason['low-confidence'], { n: e.selfConfidence ?? 0 });
    case 'not-recent':
      return fmt(t.home.reason['not-recent'], { n: e.daysSince ?? 0 });
    case 'never-full-speed':
      return fmt(t.home.reason['never-full-speed'], { rate: formatRate(e.maxRate ?? 0) });
    case 'not-started':
      return t.home.reason['not-started'];
  }
}

function Empty() {
  const t = useT();
  return (
    <div className="grid gap-8 pt-4 lg:grid-cols-[1.1fr_1fr] lg:items-center lg:gap-14 lg:pt-10">
      <div>
        <p className="eyebrow mb-3">{t.brand.slogan}</p>
        <h2 className="max-w-[18ch] text-3xl font-semibold leading-[1.15] tracking-tight sm:text-4xl">{t.home.emptyTitle}</h2>
        <p className="mt-4 max-w-[46ch] text-[15px] leading-7 text-ink-2">{t.home.emptyBody}</p>
        <div className="mt-7">
          <LinkButton href="/import" variant="primary" size="lg" icon={<Plus />}>
            {t.home.emptyImport}
          </LinkButton>
        </div>
        <p className="mt-6 max-w-[52ch] text-[13px] leading-6 text-ink-3">{t.home.emptyPrivacy}</p>
      </div>
      {/* The method, drawn as the thing itself: two rows of eight. */}
      <div aria-hidden className="rounded-lg border border-line bg-stage p-5 sm:p-7">
        <div className="grid grid-cols-8 gap-1.5">
          {Array.from({ length: 16 }, (_, i) => (
            <div
              key={i}
              className={`tnum flex aspect-square items-center justify-center rounded-sm font-mono text-sm font-semibold sm:text-base ${
                i === 4 ? 'bg-accent text-accent-ink' : i < 4 ? 'bg-surface-2 text-ink' : 'bg-surface text-ink-3'
              }`}
            >
              {(i % 8) + 1}
            </div>
          ))}
        </div>
        <ol className="mt-5 grid grid-cols-4 gap-1.5 text-center text-xs font-medium text-ink-2">
          {t.home.emptySteps.map((step, i) => (
            <li key={step} className="border-t border-line pt-2">
              <span className="tnum mr-1 text-ink-3">{i + 1}</span>
              {step}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

export function HomeScreen() {
  const t = useT();
  const lang = useLang();
  const settings = useSettings();
  const now = useNow();
  const { data, loading } = useLiveQuery(
    async () => {
      const [projects, sections, sessions] = await Promise.all([listRecords('projects'), listRecords('sections'), listRecords('sessions')]);
      return { projects, sections, sessions };
    },
    [],
    ['projects', 'sections', 'sessions'],
  );

  const view = useMemo(() => {
    if (!data) return null;
    const projects = [...data.projects].sort((a, b) => (b.lastPracticedAt ?? b.updatedAt) - (a.lastPracticedAt ?? a.updatedAt));
    const byProject = groupBy(data.sections, (s) => s.projectId) as Record<string, Section[] | undefined>;
    const projectById = new Map(projects.map((p) => [p.id, p] as const));
    const sectionById = new Map(data.sections.map((s) => [s.id, s] as const));
    return {
      projects,
      byProject,
      projectById,
      sectionById,
      totals: practiceTotals(data.sessions, now),
      review: reviewSuggestions(data.projects, data.sections, data.sessions, now, 5),
    };
  }, [data, now]);

  const dateLabel = formatDate(now, lang);

  if (loading || !view) {
    return (
      <Page title={t.home.title} eyebrow={dateLabel}>
        <div aria-busy="true" className="h-40" />
      </Page>
    );
  }

  if (view.projects.length === 0) {
    return (
      <Page title={t.home.title} eyebrow={dateLabel}>
        <Empty />
      </Page>
    );
  }

  const current: Project = view.projects[0]!;
  const currentProgress = projectProgress(view.byProject[current.id] ?? []);
  const rest = view.projects.slice(1, 7);

  return (
    <Page title={t.home.title} eyebrow={dateLabel}>
      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="continue-heading">
          <p id="continue-heading" className="eyebrow mb-2">
            {t.home.continueEyebrow}
          </p>
          <Link href={studioHref(current.id)} className="group block">
            <div className="relative">
              <ProjectThumb src={current.thumbnail} className="rounded-lg" />
              <span className="absolute bottom-3 left-3 inline-flex h-11 items-center gap-2 rounded-md bg-accent px-4 text-sm font-semibold text-accent-ink transition-transform group-hover:translate-x-0.5">
                <Play className="size-4 fill-current" aria-hidden />
                {current.lastPracticedAt ? t.home.continueAction : t.home.startAction}
              </span>
            </div>
            <div className="mt-3 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="truncate text-xl font-semibold leading-7">{current.title || t.common.untitled}</h2>
                <p className="mt-0.5 text-[13px] text-ink-2">
                  {current.lastPracticedAt
                    ? fmt(t.home.lastPracticed, { when: formatRelative(current.lastPracticedAt, lang, now) })
                    : t.home.notPracticedYet}
                </p>
              </div>
              <p className="tnum shrink-0 pt-1 text-[13px] text-ink-2">
                {currentProgress.sectionCount > 0
                  ? fmt(t.home.sectionsDone, { done: currentProgress.completedCount, total: currentProgress.sectionCount })
                  : t.home.noSections}
              </p>
            </div>
            {currentProgress.ratio !== null ? <ProgressBar ratio={currentProgress.ratio} label={current.title} className="mt-3" /> : null}
          </Link>
        </section>

        <div className="space-y-8">
          <section aria-labelledby="goal-heading">
            <div className="mb-3 flex items-center justify-between">
              <p id="goal-heading" className="eyebrow">
                {t.home.goalEyebrow}
              </p>
              {view.totals.streakDays > 1 ? (
                <Tag tone="neutral">
                  <Flame className="size-3" aria-hidden />
                  {fmt(t.home.streak, { n: view.totals.streakDays })}
                </Tag>
              ) : null}
            </div>
            <div className="flex gap-6 border-y border-line py-4">
              <Goal label={t.home.today} doneSec={view.totals.todaySec} goalMin={settings.dailyGoalMin} />
              <div className="w-px bg-line" aria-hidden />
              <Goal label={t.home.thisWeek} doneSec={view.totals.weekSec} goalMin={settings.weeklyGoalMin} />
            </div>
          </section>

          <section aria-labelledby="review-heading">
            <p id="review-heading" className="eyebrow mb-2">
              {t.home.reviewEyebrow}
            </p>
            {view.review.length === 0 ? (
              <p className="text-[13px] leading-6 text-ink-3">{t.home.reviewEmpty}</p>
            ) : (
              <ul className="divide-y divide-line border-y border-line">
                {view.review.map((item) => {
                  const section = view.sectionById.get(item.sectionId);
                  const project = view.projectById.get(item.projectId);
                  if (!section || !project) return null;
                  return (
                    <li key={item.sectionId}>
                      <Link href={studioHref(project.id, { sectionId: section.id })} className="group flex min-h-14 items-center gap-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{section.name}</p>
                          <p className="truncate text-[13px] text-ink-2">
                            {project.title} · {reasonText(t, item)}
                          </p>
                        </div>
                        <ArrowRight className="size-4 shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>

      {rest.length > 0 ? (
        <section className="mt-12" aria-labelledby="recent-heading">
          <SectionHeading
            eyebrow={t.home.recentEyebrow}
            title={t.home.recentTitle}
            action={
              <Link href="/library" className="text-[13px] font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline">
                {t.home.seeAll}
              </Link>
            }
          />
          <ul id="recent-heading" className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3">
            {rest.map((project) => {
              const progress = projectProgress(view.byProject[project.id] ?? []);
              return (
                <li key={project.id}>
                  <Link href={studioHref(project.id)} className="group block">
                    <ProjectThumb src={project.thumbnail} />
                    <p className="mt-2 truncate text-sm font-medium group-hover:underline group-hover:underline-offset-4">
                      {project.title || t.common.untitled}
                    </p>
                    <p className="tnum truncate text-xs text-ink-3">
                      {progress.sectionCount > 0
                        ? fmt(t.home.sectionsDone, { done: progress.completedCount, total: progress.sectionCount })
                        : t.status[project.status]}
                    </p>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <InstallHint />
    </Page>
  );
}
