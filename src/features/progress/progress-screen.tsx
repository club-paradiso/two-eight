'use client';

import { RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useMemo, type ReactNode } from 'react';
import { Page } from '@/components/shell/app-shell';
import { Button, LinkButton } from '@/components/ui/button';
import { Notice, ProgressBar } from '@/components/ui/controls';
import { goalProgress, practiceTotals, reviewSuggestions, sectionHistories } from '@/engines/practice/insights';
import { listRecords } from '@/engines/storage/db';
import { useNow } from '@/hooks/use-env';
import { useLiveQuery } from '@/hooks/use-live-query';
import { fmt, useLang, useT } from '@/i18n';
import { errorMessage } from '@/lib/util';
import { formatDate, formatNumber } from '@/lib/format';
import { useSettings } from '@/stores/settings';
import { DailyChart } from './daily-chart';
import { firstSessionAt, projectRows, rateDistribution, recentSessions } from './progress-data';
import { ProjectBreakdown } from './project-breakdown';
import { ReviewList } from './review-list';
import { SessionList } from './session-list';
import { SpeedBreakdown } from './speed-breakdown';
import { countText, durationText } from './text';

/** The per-day chart always computes 30 days; it shows the last 14 or 30. */
const CHART_DAYS = 30;

function Stat({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 border-t border-line pt-3">
      <dt className="text-[13px] leading-5 text-ink-2">{label}</dt>
      <dd className="tnum mt-1 text-2xl font-semibold leading-8 tracking-tight">{value}</dd>
      {children ? <dd className="mt-1.5 text-xs leading-4 text-ink-3">{children}</dd> : null}
    </div>
  );
}

function GoalLine({ label, doneSec, goalMin }: { label: string; doneSec: number; goalMin: number }) {
  const t = useT();
  const lang = useLang();
  const progress = goalProgress(doneSec, goalMin);
  if (!progress) {
    return (
      <>
        {t.progress.noGoal} ·{' '}
        <Link href="/settings#goals" className="hit-44 text-ink-2 underline underline-offset-2 hover:text-ink">
          {t.progress.setGoal}
        </Link>
      </>
    );
  }
  return (
    <>
      <ProgressBar ratio={progress.ratio} label={label} className="mb-1.5" />
      <span className="tnum">
        {progress.met ? t.progress.goalMet : fmt(t.progress.goalOf, { done: durationText(doneSec, lang), goal: durationText(goalMin * 60, lang) })}
      </span>
    </>
  );
}

function Empty({ hasProjects }: { hasProjects: boolean }) {
  const t = useT();
  return (
    <div className="max-w-[60ch] border-t border-line pt-8">
      <h2 className="text-2xl font-semibold leading-8 tracking-tight">{t.progress.emptyTitle}</h2>
      <p className="mt-3 text-[15px] leading-7 text-ink-2">{t.progress.emptyBody}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        {hasProjects ? (
          <>
            <LinkButton href="/library" variant="primary" size="lg">
              {t.progress.emptyLibrary}
            </LinkButton>
            <LinkButton href="/import" variant="outline" size="lg">
              {t.progress.emptyImport}
            </LinkButton>
          </>
        ) : (
          <>
            <LinkButton href="/import" variant="primary" size="lg">
              {t.progress.emptyImport}
            </LinkButton>
            <LinkButton href="/library" variant="outline" size="lg">
              {t.progress.emptyLibrary}
            </LinkButton>
          </>
        )}
      </div>
      <p className="mt-6 text-[13px] leading-6 text-ink-3">{t.progress.emptyNothingEstimated}</p>
    </div>
  );
}

export function ProgressScreen() {
  const t = useT();
  const lang = useLang();
  const settings = useSettings();
  const now = useNow();
  const { data, loading, error, reload } = useLiveQuery(
    async () => {
      const [projects, sections, sessions] = await Promise.all([listRecords('projects'), listRecords('sections'), listRecords('sessions')]);
      return { projects, sections, sessions };
    },
    [],
    ['projects', 'sections', 'sessions'],
  );

  const view = useMemo(() => {
    if (!data) return null;
    const { projects, sections, sessions } = data;
    return {
      hasProjects: projects.length > 0,
      sessionCount: sessions.length,
      firstAt: firstSessionAt(sessions),
      totals: practiceTotals(sessions, now, CHART_DAYS),
      rates: rateDistribution(sessions),
      projects: projectRows(projects, sections, sessions),
      review: reviewSuggestions(projects, sections, sessions, now, 6),
      history: sectionHistories(sessions),
      recent: recentSessions(sessions),
      projectById: new Map(projects.map((project) => [project.id, project] as const)),
      sectionById: new Map(sections.map((section) => [section.id, section] as const)),
    };
  }, [data, now]);

  if (error && !data) {
    return (
      <Page title={t.progress.title}>
        <Notice
          tone="danger"
          title={t.progress.loadErrorTitle}
          action={
            <Button variant="outline" size="sm" icon={<RotateCcw />} onClick={reload}>
              {t.common.retry}
            </Button>
          }
        >
          <p>{t.progress.loadErrorBody}</p>
          <details className="mt-1">
            <summary className="cursor-pointer">{t.common.details}</summary>
            <p className="mt-1 break-words font-mono text-xs">{errorMessage(error)}</p>
          </details>
        </Notice>
      </Page>
    );
  }

  if (loading || !view) {
    return (
      <Page title={t.progress.title}>
        <div aria-busy="true" className="h-40" />
      </Page>
    );
  }

  if (view.sessionCount === 0) {
    return (
      <Page title={t.progress.title}>
        <Empty hasProjects={view.hasProjects} />
      </Page>
    );
  }

  const { totals } = view;
  const eyebrow = view.firstAt !== null ? fmt(t.progress.since, { date: formatDate(view.firstAt, lang) }) : undefined;

  return (
    <Page title={t.progress.title} eyebrow={eyebrow}>
      <section aria-label={t.progress.overviewHeading}>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label={t.progress.today} value={durationText(totals.todaySec, lang)}>
            <GoalLine label={t.progress.today} doneSec={totals.todaySec} goalMin={settings.dailyGoalMin} />
          </Stat>
          <Stat label={t.progress.thisWeek} value={durationText(totals.weekSec, lang)}>
            <GoalLine label={t.progress.thisWeek} doneSec={totals.weekSec} goalMin={settings.weeklyGoalMin} />
            <span className="mt-0.5 block">{t.progress.weekHint}</span>
          </Stat>
          <Stat label={t.progress.total} value={durationText(totals.totalSec, lang)}>
            {t.progress.totalHint}
          </Stat>
          <Stat label={t.progress.sessions} value={formatNumber(totals.sessionCount, lang)}>
            {t.progress.sessionsHint}
          </Stat>
          <Stat label={t.progress.streak} value={countText(totals.streakDays, t.progress.daysOne, t.progress.daysOther, lang)}>
            {t.progress.streakHint}
          </Stat>
        </dl>
      </section>

      <div className="mt-12 grid gap-x-12 gap-y-12 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <DailyChart daily={totals.daily} dailyGoalMin={settings.dailyGoalMin} />
        <SpeedBreakdown distribution={view.rates} />
      </div>

      <div className="mt-12 grid gap-x-12 gap-y-12 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <ProjectBreakdown rows={view.projects.rows} unpracticedCount={view.projects.unpracticedCount} nowMs={now} />
        <ReviewList
          suggestions={view.review}
          sectionById={view.sectionById}
          projectById={view.projectById}
          history={view.history}
          nowMs={now}
        />
      </div>

      <div className="mt-12">
        <SessionList sessions={view.recent} projectById={view.projectById} nowMs={now} />
      </div>
    </Page>
  );
}
