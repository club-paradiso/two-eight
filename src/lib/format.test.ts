import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, formatRate, formatRelative, formatTimecode, parseTimecode } from './format';

describe('formatTimecode', () => {
  it.each([
    [0, '0:00.00'],
    [5.5, '0:05.50'],
    [83.45, '1:23.45'],
    [600, '10:00.00'],
    [3723.5, '1:02:03.50'],
    [36_000, '10:00:00.00'],
  ])('%s s → %s', (seconds, text) => {
    expect(formatTimecode(seconds)).toBe(text);
  });

  it('carries rounding into the next unit', () => {
    expect(formatTimecode(59.999)).toBe('1:00.00');
    expect(formatTimecode(3599.999)).toBe('1:00:00.00');
    expect(formatTimecode(61.6, { fraction: 0 })).toBe('1:02');
  });

  it('supports 0–3 fraction digits', () => {
    expect(formatTimecode(61.25, { fraction: 0 })).toBe('1:01');
    expect(formatTimecode(61.25, { fraction: 1 })).toBe('1:01.3');
    expect(formatTimecode(61.25, { fraction: 2 })).toBe('1:01.25');
    expect(formatTimecode(1.5, { fraction: 3 })).toBe('0:01.500');
    expect(formatTimecode(0.007, { fraction: 3 })).toBe('0:00.007');
  });

  it('signs negative times', () => {
    expect(formatTimecode(-1.5)).toBe('-0:01.50');
    expect(formatTimecode(-61)).toBe('-1:01.00');
    expect(formatTimecode(-3723.5)).toBe('-1:02:03.50');
  });

  it('does not show a minus sign on values that round to zero', () => {
    expect(formatTimecode(-0)).toBe('0:00.00');
    expect(formatTimecode(-0.001)).toBe('0:00.00');
    expect(formatTimecode(-0.4, { fraction: 0 })).toBe('0:00');
  });

  it('shows a placeholder, not a number, for non-finite input', () => {
    expect(formatTimecode(Number.NaN)).toBe('--:--');
    expect(formatTimecode(Number.POSITIVE_INFINITY)).toBe('--:--');
    expect(formatTimecode(Number.NEGATIVE_INFINITY)).toBe('--:--');
  });
});

describe('parseTimecode', () => {
  it.each([
    ['1:23.45', 83.45],
    ['83.45', 83.45],
    ['90', 90],
    ['1:02:03', 3723],
    ['1:02:03.5', 3723.5],
    ['0:05,5', 5.5],
    ['  1:00  ', 60],
    ['0:00.007', 0.007],
  ])('%s → %s', (text, seconds) => {
    expect(parseTimecode(text)).toBeCloseTo(seconds, 9);
  });

  it.each(['', '   ', 'abc', '1:2:3:4', '-1', '1::2', '1:', ':30', '1.2.3', '1:23.4567', '1e3', '0x10', '1 :30', '１:30', '1234', '--:--'])(
    'rejects %j',
    (text) => {
      expect(parseTimecode(text)).toBeNull();
    },
  );

  it('round-trips everything formatTimecode produces for non-negative times', () => {
    for (const seconds of [0, 0.01, 5.5, 59.99, 83.45, 600, 3599.99, 3723.5, 36_000, 359_999.99]) {
      expect(parseTimecode(formatTimecode(seconds))).toBeCloseTo(seconds, 6);
    }
    expect(parseTimecode(formatTimecode(61.25, { fraction: 3 }))).toBeCloseTo(61.25, 9);
  });
});

describe('formatRate', () => {
  it.each([
    [1, '1.0×'],
    [2, '2.0×'],
    [0.5, '0.5×'],
    [0.9, '0.9×'],
    [0.75, '0.75×'],
    [1.25, '1.25×'],
    [0.333, '0.33×'],
  ])('%s → %s', (rate, text) => {
    expect(formatRate(rate)).toBe(text);
  });
});

describe('formatBytes', () => {
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;
  const TB = GB * 1024;

  it.each([
    [0, '0 B'],
    [1023, '1,023 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [150 * MB, '150 MB'],
    [1.5 * GB, '1.5 GB'],
    [2 * TB, '2 TB'],
    [5000 * TB, '5,000 TB'],
  ])('en: %s → %s', (bytes, text) => {
    expect(formatBytes(bytes, 'en')).toBe(text);
  });

  it('ko uses the same units with Korean number formatting', () => {
    expect(formatBytes(1536, 'ko')).toBe('1.5 KB');
    expect(formatBytes(1023, 'ko')).toBe('1,023 B');
    expect(formatBytes(2.25 * GB, 'ko')).toBe('2.3 GB');
  });

  it('shows a dash for values that are not a size', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatBytes(bad, 'en')).toBe('—');
      expect(formatBytes(bad, 'ko')).toBe('—');
    }
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0 sec', '0초'],
    [45, '45 sec', '45초'],
    [59.6, '1 min', '1분'],
    [90, '1 min', '1분'],
    [300, '5 min', '5분'],
    [3600, '1 hr', '1시간'],
    [4800, '1 hr 20 min', '1시간 20분'],
    [7260, '2 hr 1 min', '2시간 1분'],
    [100 * 3600, '100 hr', '100시간'],
  ])('%s s → "%s" / "%s"', (seconds, en, ko) => {
    expect(formatDuration(seconds, 'en')).toBe(en);
    expect(formatDuration(seconds, 'ko')).toBe(ko);
  });

  it('never shows a negative duration', () => {
    expect(formatDuration(-30, 'en')).toBe('0 sec');
  });
});

describe('formatRelative', () => {
  const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
  const SEC = 1000;
  const MIN = 60 * SEC;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it.each([
    [0, 'just now'],
    [-30 * SEC, 'just now'],
    [-5 * MIN, '5 minutes ago'],
    [-90 * MIN, '1 hour ago'],
    [-3 * HOUR, '3 hours ago'],
    [-1 * DAY, 'yesterday'],
    [-3 * DAY, '3 days ago'],
    [-45 * DAY, 'last month'],
    [-100 * DAY, '3 months ago'],
    [-400 * DAY, 'last year'],
    [-800 * DAY, '2 years ago'],
    [2 * HOUR, 'in 2 hours'],
    [3 * DAY, 'in 3 days'],
  ])('en: %s ms → %s', (offset, text) => {
    expect(formatRelative(NOW + offset, 'en', NOW)).toBe(text);
  });

  it('says "방금" for the last minute in Korean', () => {
    expect(formatRelative(NOW - 20 * SEC, 'ko', NOW)).toBe('방금');
  });

  it('speaks Korean', () => {
    expect(formatRelative(NOW - 3 * DAY, 'ko', NOW)).toBe('3일 전');
    expect(formatRelative(NOW - DAY, 'ko', NOW)).toBe('어제');
    expect(formatRelative(NOW + 2 * HOUR, 'ko', NOW)).toBe('2시간 후');
    expect(formatRelative(NOW - 5 * MIN, 'ko', NOW)).toBe('5분 전');
  });

  it('defaults to the current time', () => {
    expect(formatRelative(Date.now() - 3 * DAY, 'en')).toBe('3 days ago');
  });
});
