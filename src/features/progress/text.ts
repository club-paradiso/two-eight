import { fmt } from '@/i18n';
import { formatDuration, formatNumber, locale } from '@/lib/format';
import type { Language } from '@/lib/types';

/** "1 session" / "3 sessions"; Korean uses the same template for both. */
export function countText(n: number, one: string, other: string, lang: Language): string {
  return n === 1 ? one : fmt(other, { n: formatNumber(n, lang) });
}

/** Like `formatDuration`, but an empty day reads "0 min" rather than "0 sec". */
export function durationText(seconds: number, lang: Language): string {
  if (Math.round(seconds) <= 0) {
    return new Intl.NumberFormat(locale(lang), { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(0);
  }
  return formatDuration(seconds, lang);
}

/** "Wed, Dec 9" / "12월 9일 (수)". */
export function dayText(timestamp: number, lang: Language): string {
  return new Intl.DateTimeFormat(locale(lang), { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(timestamp));
}

/** Axis tick: "9" / "9일". */
export function dayOfMonthText(timestamp: number, lang: Language): string {
  return new Intl.DateTimeFormat(locale(lang), { day: 'numeric' }).format(new Date(timestamp));
}

/** Axis tick where the month changes: "Nov 11" / "11월 11일". */
export function monthDayText(timestamp: number, lang: Language): string {
  return new Intl.DateTimeFormat(locale(lang), { month: 'short', day: 'numeric' }).format(new Date(timestamp));
}

/** "Dec 9, 6:12 PM" / "12월 9일 오후 6:12" — the year only when it is not the current one. */
export function sessionTimeText(timestamp: number, lang: Language, nowMs: number): string {
  const sameYear = new Date(timestamp).getFullYear() === new Date(nowMs).getFullYear();
  return new Intl.DateTimeFormat(locale(lang), {
    year: sameYear ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

/** `underOne` is shown for a share that rounds to 0 % but is not zero, rather than a misleading "0%". */
export function percentText(ratio: number, lang: Language, underOne: string): string {
  if (ratio > 0 && ratio < 0.005) return underOne;
  return new Intl.NumberFormat(locale(lang), { style: 'percent', maximumFractionDigits: 0 }).format(ratio);
}
