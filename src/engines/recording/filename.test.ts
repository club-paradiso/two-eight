import { describe, expect, it } from 'vitest';
import { exportFileName, sanitizeFileStem } from './filename';

const at = new Date(2026, 11, 9, 7, 5, 3).getTime(); // local time

describe('exportFileName', () => {
  it('keeps Korean and adds a local timestamp and the right extension', () => {
    expect(exportFileName('뉴진스 Hype Boy 안무', at, 'video/webm;codecs=vp8,opus')).toBe('뉴진스 Hype Boy 안무_2026-12-09_07-05-03.webm');
    expect(exportFileName('연습', at, 'video/mp4;codecs=avc1')).toBe('연습_2026-12-09_07-05-03.mp4');
    expect(exportFileName('연습', new Date(at), null)).toBe('연습_2026-12-09_07-05-03.webm');
  });

  it('strips path separators, reserved and control characters', () => {
    expect(exportFileName('../../etc/passwd', at, 'video/webm')).toBe('etc passwd_2026-12-09_07-05-03.webm');
    expect(exportFileName('a:b*c?d"e<f>g|h\\i', at, 'video/mp4')).toBe('a b c d e f g h i_2026-12-09_07-05-03.mp4');
    expect(exportFileName('tab\there\nnew\u0000line‮', at, 'video/mp4')).toBe('tab here new line_2026-12-09_07-05-03.mp4');
  });

  it('falls back for empty titles and dodges Windows device names', () => {
    expect(exportFileName('   ', at, 'video/webm')).toBe('two-eight_2026-12-09_07-05-03.webm');
    expect(exportFileName('...', at, 'video/webm')).toBe('two-eight_2026-12-09_07-05-03.webm');
    expect(sanitizeFileStem('CON')).toBe('_CON');
    expect(sanitizeFileStem('trailing. ')).toBe('trailing');
    expect(exportFileName('x', Number.NaN, 'video/webm')).toBe('x.webm');
  });

  it('normalises decomposed Hangul and caps the length without splitting characters', () => {
    expect(sanitizeFileStem('한글'.normalize('NFD'))).toBe('한글');
    const long = '춤'.repeat(200);
    expect(Array.from(sanitizeFileStem(long))).toHaveLength(80);
    expect(sanitizeFileStem('😀'.repeat(100))).toBe('😀'.repeat(80));
  });
});
