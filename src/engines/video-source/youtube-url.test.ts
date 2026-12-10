import { describe, expect, it } from 'vitest';
import { isSafeImageRef } from '@/engines/storage/validate';
import {
  buildSearchQuery,
  parseStartParam,
  parseYouTubeUrl,
  youTubeSearchPageUrl,
  youTubeThumbnail,
  youTubeWatchUrl,
  type SearchPreset,
  type YouTubeParseError,
} from './youtube-url';

const ID = 'dQw4w9WgXcQ';

function videoIdOf(input: string): string | undefined {
  const result = parseYouTubeUrl(input);
  return result.ok ? result.value.videoId : undefined;
}

function errorOf(input: string): YouTubeParseError | undefined {
  const result = parseYouTubeUrl(input);
  return result.ok ? undefined : result.error;
}

function startOf(input: string): number | undefined {
  const result = parseYouTubeUrl(input);
  if (!result.ok) throw new Error(`expected ${input} to parse, got ${result.error}`);
  return result.value.startSec;
}

describe('parseYouTubeUrl — accepted shapes', () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `http://youtube.com/watch?v=${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}&feature=share`,
    `https://music.youtube.com/watch?v=${ID}&list=RDAMVM${ID}`,
    `https://www.youtube.com/watch?app=desktop&v=${ID}&ab_channel=HYBELABELS`,
    `https://www.youtube.com/watch?v=${ID}&list=PL1234567890`,
    `https://youtu.be/${ID}`,
    `youtu.be/${ID}?si=AbCdEf123`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://youtube.com/shorts/${ID}?feature=share`,
    `https://www.youtube.com/embed/${ID}?rel=0`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/live/${ID}?si=x`,
    `https://www.youtube.com/v/${ID}`,
    `HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`,
    `https://www.youtube.com:443/watch?v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}#comments`,
    `   https://youtu.be/${ID}  \n`,
    ID,
    `  ${ID}\t`,
  ])('%s', (input) => {
    expect(videoIdOf(input)).toBe(ID);
  });

  it('accepts ids with - and _', () => {
    expect(videoIdOf('https://youtu.be/a-b_c-d_e-f')).toBe('a-b_c-d_e-f');
    expect(videoIdOf('_-_-_-_-_-_')).toBe('_-_-_-_-_-_');
  });

  it('returns no start time when the URL has none', () => {
    expect(parseYouTubeUrl(`https://youtu.be/${ID}`)).toEqual({ ok: true, value: { videoId: ID, startSec: undefined } });
    expect(parseYouTubeUrl(ID)).toEqual({ ok: true, value: { videoId: ID } });
  });
});

describe('parseYouTubeUrl — start time', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}&t=90`, 90],
    [`https://www.youtube.com/watch?v=${ID}&t=90s`, 90],
    [`https://www.youtube.com/watch?v=${ID}&t=1m30s`, 90],
    [`https://www.youtube.com/watch?v=${ID}&t=1h2m3s`, 3723],
    [`https://www.youtube.com/watch?v=${ID}&t=2h`, 7200],
    [`https://www.youtube.com/watch?v=${ID}&t=0`, 0],
    [`https://youtu.be/${ID}?t=42`, 42],
    [`https://www.youtube.com/embed/${ID}?start=75`, 75],
    [`https://www.youtube.com/watch?v=${ID}&t=1:30`, 90],
  ])('%s → %s s', (input, seconds) => {
    expect(startOf(input)).toBe(seconds);
  });

  it('ignores start values it cannot read, without rejecting the video', () => {
    for (const t of ['abc', '-5', '1.5', '', '90x', 'm']) {
      expect(startOf(`https://www.youtube.com/watch?v=${ID}&t=${t}`)).toBeUndefined();
    }
  });

  it('prefers t= over start=', () => {
    expect(startOf(`https://www.youtube.com/watch?v=${ID}&start=10&t=20`)).toBe(20);
  });

  it('parseStartParam handles each documented form', () => {
    expect(parseStartParam(null)).toBeUndefined();
    expect(parseStartParam('')).toBeUndefined();
    expect(parseStartParam('90')).toBe(90);
    expect(parseStartParam('1h2m3s')).toBe(3723);
    expect(parseStartParam('45s')).toBe(45);
    expect(parseStartParam('1:30')).toBe(90);
    expect(parseStartParam('1:02:03')).toBe(3723);
    expect(parseStartParam('1:75')).toBeUndefined();
    expect(parseStartParam('h')).toBeUndefined();
  });
});

describe('parseYouTubeUrl — rejections', () => {
  it('empty input', () => {
    expect(errorOf('')).toBe('empty');
    expect(errorOf('   \n')).toBe('empty');
  });

  it.each([
    `https://youtube.com.evil.example/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://www.youtube.co/watch?v=${ID}`,
    `https://youtu.be.evil.example/${ID}`,
    `https://evil.example/youtube.com/watch?v=${ID}`,
    `https://evil.example/?u=https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com@evil.example/watch?v=${ID}`,
    `https://vimeo.com/123456`,
  ])('rejects the non-YouTube host in %s', (input) => {
    expect(errorOf(input)).toBe('not-youtube');
  });

  it.each(['javascript:alert(1)', 'not a url', 'https://', 'data:text/html,<script>alert(1)</script>'])(
    'rejects %s as not a URL',
    (input) => {
      expect(errorOf(input)).toBe('not-a-url');
    },
  );

  it('rejects absurdly long input', () => {
    expect(errorOf(`https://www.youtube.com/watch?v=${ID}&x=${'a'.repeat(2100)}`)).toBe('not-a-url');
  });

  it('never accepts other schemes', () => {
    expect(parseYouTubeUrl(`ftp://youtube.com/watch?v=${ID}`).ok).toBe(false);
    expect(parseYouTubeUrl(`file:///youtube.com/watch?v=${ID}`).ok).toBe(false);
  });

  it.each([
    'https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG',
    'https://www.youtube.com/watch?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG',
    'https://music.youtube.com/playlist?list=OLAK5uy_abc',
    'https://www.youtube.com/embed/videoseries?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG',
  ])('reports playlist-only links: %s', (input) => {
    expect(errorOf(input)).toBe('playlist-only');
  });

  it.each([
    'https://www.youtube.com/',
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${ID}X`,
    'https://www.youtube.com/watch?v=dQw4w9WgX<Q',
    'https://www.youtube.com/watch?v=dQw4w9WgX%20',
    'https://youtu.be/',
    'https://youtu.be/short',
    'https://www.youtube.com/@NewJeans_official',
    'https://www.youtube.com/channel/UCMki_UkHb4qSc0qyEcOHHJw',
    'https://www.youtube.com/results?search_query=hype+boy',
    'https://www.youtube.com/shorts/',
  ])('reports a missing or invalid video id: %s', (input) => {
    expect(errorOf(input)).toBe('no-video-id');
  });

  it('does not treat near-ids as bare ids', () => {
    expect(parseYouTubeUrl('dQw4w9WgXc!').ok).toBe(false);
    expect(parseYouTubeUrl('dQw4w9WgXc').ok).toBe(false);
    expect(parseYouTubeUrl('dQw4w9WgXcQQ').ok).toBe(false);
  });
});

describe('youTubeWatchUrl / youTubeThumbnail', () => {
  it('builds canonical watch URLs, with whole-second start times only when positive', () => {
    expect(youTubeWatchUrl(ID)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youTubeWatchUrl(ID, 90.9)).toBe(`https://www.youtube.com/watch?v=${ID}&t=90s`);
    expect(youTubeWatchUrl(ID, 0)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youTubeWatchUrl(ID, -3)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youTubeWatchUrl(ID, Number.NaN)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youTubeWatchUrl('a&b=c')).toBe('https://www.youtube.com/watch?v=a%26b%3Dc');
  });

  it('round-trips through parseYouTubeUrl', () => {
    expect(parseYouTubeUrl(youTubeWatchUrl(ID, 125))).toEqual({ ok: true, value: { videoId: ID, startSec: 125 } });
  });

  it('points thumbnails at the static image host, which the backup validator accepts', () => {
    expect(youTubeThumbnail(ID)).toBe(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`);
    expect(youTubeThumbnail(ID, 'mq')).toBe(`https://i.ytimg.com/vi/${ID}/mqdefault.jpg`);
    expect(isSafeImageRef(youTubeThumbnail(ID))).toBe(true);
    expect(youTubeThumbnail('../x')).toBe('https://i.ytimg.com/vi/..%2Fx/hqdefault.jpg');
  });
});

describe('buildSearchQuery', () => {
  const parts = { artist: 'NewJeans', song: 'Hype Boy', member: 'Hanni' };

  it.each<[SearchPreset, string]>([
    ['dance-practice', 'NewJeans Hype Boy dance practice'],
    ['mirrored', 'NewJeans Hype Boy dance practice mirrored'],
    ['slow', 'NewJeans Hype Boy dance mirrored slow'],
    ['tutorial', 'NewJeans Hype Boy dance tutorial'],
    ['member-focus', 'NewJeans Hype Boy Hanni fancam'],
  ])('%s', (preset, expected) => {
    expect(buildSearchQuery(parts, preset)).toBe(expected);
  });

  it('uses the member only for the member-focus preset, and appends free text', () => {
    expect(buildSearchQuery(parts)).toBe('NewJeans Hype Boy');
    expect(buildSearchQuery({ ...parts, free: 'stage ver' }, 'tutorial')).toBe('NewJeans Hype Boy stage ver dance tutorial');
  });

  it('drops blank parts and collapses whitespace', () => {
    expect(buildSearchQuery({ artist: '  ', song: ' Hype   Boy ', free: '\tlive\n' })).toBe('Hype Boy live');
    expect(buildSearchQuery({})).toBe('');
    expect(buildSearchQuery({}, 'dance-practice')).toBe('dance practice');
  });

  it('caps the query at 200 characters', () => {
    expect(buildSearchQuery({ free: 'a'.repeat(500) }, 'mirrored')).toHaveLength(200);
  });

  it('never cuts an emoji in half at the cap, so the result can always be URL-encoded', () => {
    const query = buildSearchQuery({ free: `${'a'.repeat(199)}💃 dance` });
    expect(query.length).toBeLessThanOrEqual(200);
    expect(() => encodeURIComponent(query)).not.toThrow();
    expect(() => youTubeSearchPageUrl(query)).not.toThrow();
    expect(query.startsWith('a'.repeat(199))).toBe(true);
  });
});

describe('youTubeSearchPageUrl', () => {
  it('encodes Korean and reserved characters so the query survives intact', () => {
    const query = '뉴진스 Hype Boy 안무 거울모드 & 0.5배속 #shorts';
    const url = youTubeSearchPageUrl(query);
    const prefix = 'https://www.youtube.com/results?search_query=';
    expect(url.startsWith(prefix)).toBe(true);
    const encoded = url.slice(prefix.length);
    expect(encoded.startsWith('%EB%89%B4%EC%A7%84%EC%8A%A4%20Hype%20Boy')).toBe(true);
    expect(encoded).not.toMatch(/[ &#?=ㄱ-힣]/);
    const parsed = new URL(url);
    expect(parsed.hostname).toBe('www.youtube.com');
    expect(parsed.searchParams.get('search_query')).toBe(query);
    expect(Array.from(parsed.searchParams.keys())).toEqual(['search_query']);
  });
});
