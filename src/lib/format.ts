import type { Language } from './types';

/**
 * Timecode for the transport: `m:ss.cc` (centiseconds) or `h:mm:ss.cc`.
 * Centiseconds, not frames: we cannot know the true frame rate of every source.
 */
export function formatTimecode(seconds: number, opts: { fraction?: 0 | 1 | 2 | 3 } = {}): string {
  const fraction = opts.fraction ?? 2;
  if (!Number.isFinite(seconds)) return '--:--';
  const scale = 10 ** fraction;
  const total = Math.round(Math.abs(seconds) * scale);
  // Only signed when something non-zero is shown: -0.001 s is "0:00.00", not "-0:00.00".
  const negative = seconds < 0 && total > 0;
  const whole = Math.floor(total / scale);
  const frac = total % scale;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const head = h > 0 ? `${h}:${String(m).padStart(2, '0')}` : `${m}`;
  const tail = `${String(s).padStart(2, '0')}${fraction > 0 ? `.${String(frac).padStart(fraction, '0')}` : ''}`;
  return `${negative ? '-' : ''}${head}:${tail}`;
}

/** Parses `1:23.45`, `83.45`, `1:02:03` → seconds. Returns null when the text is not a time. */
export function parseTimecode(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!/^\d{1,3}(:\d{1,2}){0,2}([.,]\d{1,3})?$/.test(trimmed)) return null;
  const parts = trimmed.replace(',', '.').split(':').map(Number);
  if (parts.some((p) => Number.isNaN(p))) return null;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return seconds;
}

export function formatRate(rate: number): string {
  const text = rate.toFixed(2).replace(/0$/, '');
  return `${text.endsWith('.') ? `${text}0` : text}×`;
}

export function formatBytes(bytes: number, language: Language): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${new Intl.NumberFormat(locale(language), { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

export function locale(language: Language): string {
  return language === 'ko' ? 'ko-KR' : 'en-US';
}

/** "1h 20m" / "1시간 20분". Rounds to minutes; shows seconds only under a minute. */
export function formatDuration(seconds: number, language: Language): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const unit = (value: number, u: 'hour' | 'minute' | 'second') =>
    new Intl.NumberFormat(locale(language), { style: 'unit', unit: u, unitDisplay: 'short' }).format(value);
  if (h > 0) return m > 0 ? `${unit(h, 'hour')} ${unit(m, 'minute')}` : unit(h, 'hour');
  if (m > 0) return unit(m, 'minute');
  return unit(s, 'second');
}

export function formatDate(timestamp: number, language: Language): string {
  return new Intl.DateTimeFormat(locale(language), { dateStyle: 'medium' }).format(new Date(timestamp));
}

export function formatDateTime(timestamp: number, language: Language): string {
  return new Intl.DateTimeFormat(locale(language), { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(timestamp),
  );
}

/** "3 days ago" / "3일 전". */
export function formatRelative(timestamp: number, language: Language, nowMs: number = Date.now()): string {
  const diffSec = Math.round((timestamp - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat(locale(language), { numeric: 'auto' });
  if (abs < 60) return language === 'ko' ? '방금' : 'just now';
  if (abs < 3600) return rtf.format(Math.trunc(diffSec / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.trunc(diffSec / 3600), 'hour');
  if (abs < 86_400 * 30) return rtf.format(Math.trunc(diffSec / 86_400), 'day');
  if (abs < 86_400 * 365) return rtf.format(Math.trunc(diffSec / (86_400 * 30)), 'month');
  return rtf.format(Math.trunc(diffSec / (86_400 * 365)), 'year');
}

export function formatNumber(value: number, language: Language, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat(locale(language), { maximumFractionDigits }).format(value);
}

export function formatPercent(ratio: number, language: Language): string {
  return new Intl.NumberFormat(locale(language), { style: 'percent', maximumFractionDigits: 0 }).format(ratio);
}
