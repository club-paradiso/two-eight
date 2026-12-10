'use client';

import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import { Fragment, useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Segmented } from '@/components/ui/controls';
import type { PracticeTotals } from '@/engines/practice/insights';
import { fmt, useLang, useT } from '@/i18n';
import { clamp } from '@/lib/util';
import { chartScale, labelledDays, summarizeDays } from './progress-data';
import { dayOfMonthText, dayText, durationText, monthDayText } from './text';

export type DayRange = 14 | 30;
const RANGES: readonly DayRange[] = [14, 30];

/**
 * Practice time per local day. One series, so no legend box: the de-emphasis grey carries
 * every day and the accent marks today only (it is also labelled "Today" on the axis).
 * Hover, tap or arrow keys move a readout; the full numbers are always in the table below.
 */
export function DailyChart({ daily, dailyGoalMin }: { daily: PracticeTotals['daily']; dailyGoalMin: number }) {
  const t = useT();
  const lang = useLang();
  const headingId = useId();
  const readoutId = useId();
  const hintId = useId();
  const [range, setRange] = useState<DayRange>(14);
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);

  const days = daily.slice(-range);
  const count = days.length;
  const todayIndex = count - 1;
  const summary = summarizeDays(days, dailyGoalMin);
  const goalSec = dailyGoalMin > 0 ? dailyGoalMin * 60 : 0;
  const scale = chartScale(summary.maxSec, goalSec);
  const shown = active === null ? todayIndex : Math.min(active, todayIndex);
  const shownDay = days[shown];
  const pct = (seconds: number) => `${(seconds / scale.top) * 100}%`;

  // Label every other day (every day when the plot is wide) for 14 days; weekly for 30.
  const compactLabels = labelledDays(count, range === 14 ? 2 : 7);
  const wideLabels = labelledDays(count, range === 14 ? 1 : 7);

  // Over 30 days the axis crosses a month: the first tick and the first tick of a new month name it.
  const firstLabelled = compactLabels.indexOf(true);
  const tickText = (dayStart: number, index: number) => {
    if (range !== 30) return dayOfMonthText(dayStart, lang);
    const previous = days[index - 7];
    const newMonth = index === firstLabelled || (previous && new Date(previous.dayStart).getMonth() !== new Date(dayStart).getMonth());
    return newMonth ? monthDayText(dayStart, lang) : dayOfMonthText(dayStart, lang);
  };

  const indexAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return todayIndex;
    return clamp(Math.floor(((event.clientX - rect.left) / rect.width) * count), 0, todayIndex);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = active ?? todayIndex;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = from - 1;
    else if (event.key === 'ArrowRight') next = from + 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = todayIndex;
    if (next === null) return;
    event.preventDefault();
    setActive(clamp(next, 0, todayIndex));
  };

  const summaryParts = [
    fmt(t.progress.dailySummary, { total: durationText(summary.totalSec, lang), n: range }),
    fmt(t.progress.activeDays, { active: summary.activeDays, n: range }),
  ];

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-lg font-semibold leading-6">
            {t.progress.dailyTitle}
          </h2>
          <p className="tnum mt-0.5 text-[13px] leading-5 text-ink-2">
            {/* Each phrase wraps as a unit, so a line never breaks inside "practiced on 9 of 14 days". */}
            {summaryParts.map((part, index) => (
              <Fragment key={part}>
                {index > 0 ? ' · ' : null}
                <span className="inline-block">{part}</span>
              </Fragment>
            ))}
          </p>
        </div>
        <Segmented
          label={t.progress.rangeLabel}
          value={range}
          onChange={(value) => {
            setRange(value);
            setActive(null);
          }}
          options={RANGES.map((value) => ({ value, label: fmt(t.progress.rangeDays, { n: value }) }))}
          // The shared control sits on the dark stage colour, which is meant for the studio; on this page's
          // light canvas it needs the light surfaces. Touch gets 44px targets.
          className="coarse:[&_button]:h-11 light:bg-surface-2 light:[&_[aria-checked=true]]:bg-canvas"
        />
      </div>

      {summary.totalSec <= 0 ? (
        <p className="border-y border-line py-6 text-[13px] leading-5 text-ink-2">{fmt(t.progress.dailyEmpty, { n: range })}</p>
      ) : (
        <>
          <p id={readoutId} aria-live={focused ? 'polite' : 'off'} className="tnum flex min-h-5 flex-wrap items-baseline gap-x-2 text-[13px] leading-5">
            {shownDay ? (
              <>
                <span className="font-medium text-ink">
                  {dayText(shownDay.dayStart, lang)}
                  {shown === todayIndex ? ` · ${t.progress.todayTick}` : ''}
                </span>
                <span className="text-ink-2">{shownDay.seconds > 0 ? durationText(shownDay.seconds, lang) : t.progress.noPractice}</span>
              </>
            ) : null}
          </p>
          <p id={hintId} className="sr-only">
            {t.progress.chartHint}
          </p>

          <div className="@container mt-3">
            <div className="flex">
              {/* Y axis: clean minute/hour ticks. */}
              <div aria-hidden className="relative h-40 w-12 shrink-0">
                {scale.ticks.map((tick) => (
                  <span
                    key={tick}
                    className="tnum absolute right-2 translate-y-1/2 whitespace-nowrap text-[11px] leading-none text-ink-3"
                    style={{ bottom: pct(tick) }}
                  >
                    {tick === 0 ? '0' : durationText(tick, lang)}
                  </span>
                ))}
              </div>

              <div
                role="group"
                tabIndex={0}
                aria-label={fmt(t.progress.chartLabel, { n: range })}
                aria-describedby={`${readoutId} ${hintId}`}
                className="relative h-40 min-w-0 flex-1 cursor-crosshair touch-pan-y rounded-sm"
                onPointerMove={(event) => setActive(indexAt(event))}
                onPointerDown={(event) => setActive(indexAt(event))}
                onPointerLeave={(event) => {
                  if (event.pointerType === 'mouse') setActive(null);
                }}
                onKeyDown={onKeyDown}
                onFocus={() => setFocused(true)}
                onBlur={() => {
                  setFocused(false);
                  setActive(null);
                }}
              >
                {scale.ticks.map((tick) => (
                  <div
                    key={tick}
                    aria-hidden
                    className={clsx('absolute inset-x-0 border-t', tick === 0 ? 'border-line-strong' : 'border-line')}
                    style={{ bottom: pct(tick) }}
                  />
                ))}
                <div aria-hidden className="absolute inset-0 flex items-end">
                  {days.map((day, index) => {
                    const isToday = index === todayIndex;
                    const isActive = active !== null && index === shown;
                    return (
                      <div
                        key={day.dayStart}
                        className={clsx('flex h-full min-w-0 flex-1 items-end justify-center px-px', isActive && 'bg-ink/[0.06]')}
                      >
                        {day.seconds > 0 ? (
                          <div
                            className={clsx(
                              'w-full max-w-6 rounded-t-sm',
                              isToday ? 'bg-accent-text' : isActive ? 'bg-ink-2' : 'bg-ink-3 light:bg-ink-3/80',
                            )}
                            // A short practice still shows as a sliver instead of vanishing.
                            style={{ height: `max(2px, ${pct(day.seconds)})` }}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                {goalSec > 0 ? <div aria-hidden className="absolute inset-x-0 border-t border-ink-2" style={{ bottom: pct(goalSec) }} /> : null}
              </div>
            </div>

            {/* X axis: today is always labelled; spacing counts back from it. */}
            <div aria-hidden className="relative ml-12 mt-2 h-4">
              {days.map((day, index) => {
                const compact = compactLabels[index];
                const wide = wideLabels[index];
                if (!compact && !wide) return null;
                const isToday = index === todayIndex;
                const position = isToday
                  ? { right: 0 }
                  : index === 0
                    ? { left: 0 }
                    : { left: `${((index + 0.5) / count) * 100}%`, transform: 'translateX(-50%)' };
                return (
                  <span
                    key={day.dayStart}
                    className={clsx(
                      'tnum absolute top-0 whitespace-nowrap text-[11px] leading-4',
                      isToday ? 'font-semibold text-ink' : 'text-ink-3',
                      !compact && 'hidden @md:block',
                    )}
                    style={position}
                  >
                    {isToday ? t.progress.todayTick : tickText(day.dayStart, index)}
                  </span>
                );
              })}
            </div>
          </div>

          {goalSec > 0 ? (
            <div className="tnum mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs leading-5 text-ink-2">
              <span className="inline-flex items-center gap-2">
                <span aria-hidden className="h-px w-4 bg-ink-2" />
                {fmt(t.progress.goalKey, { goal: durationText(goalSec, lang) })}
              </span>
              <span>{fmt(t.progress.goalDays, { met: summary.goalDays ?? 0, n: range })}</span>
            </div>
          ) : null}

          <details className="group mt-3">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
              {t.progress.showTable}
            </summary>
            <table className="tnum mt-1 w-full max-w-md text-left text-[13px] leading-5">
              <caption className="sr-only">{fmt(t.progress.chartLabel, { n: range })}</caption>
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    {t.progress.colDate}
                  </th>
                  <th scope="col" className="py-1.5 text-right font-medium">
                    {t.progress.colTime}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {[...days].reverse().map((day, reversedIndex) => (
                  <tr key={day.dayStart}>
                    <th scope="row" className="py-1.5 pr-4 font-normal text-ink-2">
                      {dayText(day.dayStart, lang)}
                      {reversedIndex === 0 ? ` · ${t.progress.todayTick}` : ''}
                    </th>
                    <td className={clsx('py-1.5 text-right', day.seconds > 0 ? 'text-ink' : 'text-ink-3')}>
                      {day.seconds > 0 ? durationText(day.seconds, lang) : t.progress.noPractice}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
