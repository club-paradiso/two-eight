'use client';

import { ChevronRight } from 'lucide-react';
import { useId } from 'react';
import { useLang, useT } from '@/i18n';
import { formatRate } from '@/lib/format';
import type { RateDistribution } from './progress-data';
import { durationText, percentText } from './text';

/**
 * Where the practice time went, by playback rate. Rates are ordered slow → fast (their natural
 * order), every bar is the same neutral hue, and each bar's share is printed at its end; the
 * durations are in the three-way split above and in the table.
 */
export function SpeedBreakdown({ distribution }: { distribution: RateDistribution }) {
  const t = useT();
  const lang = useLang();
  const headingId = useId();
  const { totalSec, buckets } = distribution;
  const maxShare = buckets.reduce((max, bucket) => Math.max(max, bucket.share), 0);

  const split = [
    { key: 'below', label: t.progress.below, seconds: distribution.belowSec },
    { key: 'full', label: t.progress.full, seconds: distribution.fullSec },
    { key: 'above', label: t.progress.above, seconds: distribution.aboveSec },
  ];

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="mb-4">
        <h2 id={headingId} className="text-lg font-semibold leading-6">
          {t.progress.speedTitle}
        </h2>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{t.progress.speedBody}</p>
      </div>

      {totalSec <= 0 ? (
        <p className="border-y border-line py-6 text-[13px] leading-5 text-ink-2">{t.progress.speedEmpty}</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 divide-x divide-line border-y border-line py-3">
            {split.map((part) => (
              <div key={part.key} className="min-w-0 px-3 first:pl-0 last:pr-0">
                <dt className="text-xs leading-4 text-ink-2">{part.label}</dt>
                <dd className="tnum mt-1 text-xl font-semibold leading-7 tracking-tight">
                  {percentText(part.seconds / totalSec, lang, t.progress.underOnePercent)}
                </dd>
                <dd className="tnum text-xs leading-4 text-ink-3">{durationText(part.seconds, lang)}</dd>
              </div>
            ))}
          </dl>

          <ul className="mt-4 max-w-xl space-y-1.5">
            {buckets.map((bucket) => (
              <li key={bucket.rate} className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-3">
                <span className="tnum text-right text-[13px] font-medium leading-6">{formatRate(bucket.rate)}</span>
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className="h-2 shrink-0 rounded-r-sm bg-ink-3 light:bg-ink-3/80"
                    style={{ width: `calc((100% - 4.5rem) * ${maxShare > 0 ? bucket.share / maxShare : 0})`, minWidth: '2px' }}
                  />
                  <span className="tnum shrink-0 text-xs leading-6 text-ink-2">
                    {percentText(bucket.share, lang, t.progress.underOnePercent)}
                  </span>
                </span>
              </li>
            ))}
          </ul>

          <details className="group mt-3">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
              {t.progress.showTable}
            </summary>
            <table className="tnum mt-1 w-full text-left text-[13px] leading-5">
              <caption className="sr-only">{t.progress.speedTitle}</caption>
              <thead className="text-xs text-ink-3">
                <tr className="border-b border-line">
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    {t.progress.colSpeed}
                  </th>
                  <th scope="col" className="py-1.5 pr-4 text-right font-medium">
                    {t.progress.colTime}
                  </th>
                  <th scope="col" className="py-1.5 text-right font-medium">
                    {t.progress.colShare}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {buckets.map((bucket) => (
                  <tr key={bucket.rate}>
                    <th scope="row" className="py-1.5 pr-4 font-normal text-ink">
                      {formatRate(bucket.rate)}
                    </th>
                    <td className="py-1.5 pr-4 text-right text-ink-2">{durationText(bucket.seconds, lang)}</td>
                    <td className="py-1.5 text-right text-ink-2">{percentText(bucket.share, lang, t.progress.underOnePercent)}</td>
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
