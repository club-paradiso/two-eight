import { describe, expect, it } from 'vitest';
import {
  clientKey,
  createRateLimiter,
  decodeEntities,
  fetchOEmbed,
  parseSearchResponse,
  searchYouTube,
  YouTubeSearchError,
  type FetchLike,
} from './youtube';

function fakeFetch(status: number, body: unknown, seen: string[] = []): FetchLike {
  return async (input) => {
    seen.push(input);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

describe('fetchOEmbed', () => {
  it('returns title and channel from the official endpoint', async () => {
    const seen: string[] = [];
    const info = await fetchOEmbed('abcdefghijk', fakeFetch(200, { title: ' Dance Practice ', author_name: 'Studio' }, seen));
    expect(info).toEqual({ title: 'Dance Practice', channel: 'Studio' });
    expect(seen[0]).toBe('https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabcdefghijk');
  });

  it('rejects invalid ids without a request', async () => {
    const seen: string[] = [];
    expect(await fetchOEmbed('../../etc', fakeFetch(200, {}, seen))).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it('returns null on upstream errors, bad bodies and network failures', async () => {
    expect(await fetchOEmbed('abcdefghijk', fakeFetch(404, {}))).toBeNull();
    expect(await fetchOEmbed('abcdefghijk', fakeFetch(200, { title: 42 }))).toBeNull();
    expect(
      await fetchOEmbed('abcdefghijk', async () => {
        throw new Error('offline');
      }),
    ).toBeNull();
  });

  it('strips control characters and caps length', async () => {
    const info = await fetchOEmbed('abcdefghijk', fakeFetch(200, { title: `a\u0000b${'x'.repeat(400)}` }));
    expect(info?.title.startsWith('ab')).toBe(true);
    expect(info?.title.length).toBe(300);
    expect(info?.channel).toBeNull();
  });
});

describe('parseSearchResponse', () => {
  it('maps items, decodes entities and forces the static thumbnail host', () => {
    const results = parseSearchResponse({
      items: [
        {
          id: { videoId: 'abcdefghijk' },
          snippet: {
            title: 'Rock &amp; Roll &#39;Mirrored&#39; &quot;Slow&quot;',
            channelTitle: 'A&amp;B',
            publishedAt: '2026-01-01T00:00:00Z',
            thumbnails: { default: { url: 'https://evil.example/x.jpg' } },
          },
        },
        { id: { channelId: 'x' }, snippet: { title: 'a channel' } },
        { id: { videoId: 'bad' }, snippet: { title: 'bad id' } },
        null,
      ],
    });
    expect(results).toEqual([
      {
        videoId: 'abcdefghijk',
        title: `Rock & Roll 'Mirrored' "Slow"`,
        channel: 'A&B',
        publishedAt: '2026-01-01T00:00:00Z',
        thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg',
      },
    ]);
  });

  it('tolerates garbage', () => {
    expect(parseSearchResponse(null)).toEqual([]);
    expect(parseSearchResponse({ items: 'no' })).toEqual([]);
  });

  it('decodes numeric entities', () => {
    expect(decodeEntities('&#xAC00;&#45208;')).toBe('가나');
  });
});

describe('searchYouTube', () => {
  it('asks only for embeddable videos and passes the key server-side', async () => {
    const seen: string[] = [];
    await searchYouTube('artist song dance practice', 'KEY', fakeFetch(200, { items: [] }, seen));
    const url = new URL(seen[0]!);
    expect(url.origin + url.pathname).toBe('https://www.googleapis.com/youtube/v3/search');
    expect(url.searchParams.get('videoEmbeddable')).toBe('true');
    expect(url.searchParams.get('type')).toBe('video');
    expect(url.searchParams.get('key')).toBe('KEY');
    expect(url.searchParams.get('q')).toBe('artist song dance practice');
  });

  it('classifies failures', async () => {
    await expect(searchYouTube('q', 'K', fakeFetch(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }))).rejects.toMatchObject({
      code: 'quota',
    });
    await expect(searchYouTube('q', 'K', fakeFetch(400, { error: { message: 'API key not valid' } }))).rejects.toMatchObject({
      code: 'bad-key',
    });
    await expect(searchYouTube('q', 'K', fakeFetch(500, {}))).rejects.toBeInstanceOf(YouTubeSearchError);
    await expect(
      searchYouTube('q', 'K', async () => {
        throw new TypeError('network');
      }),
    ).rejects.toMatchObject({ code: 'upstream' });
  });

  it('times out', async () => {
    const never: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    await expect(searchYouTube('q', 'K', never, 10)).rejects.toMatchObject({ code: 'timeout' });
  });
});

describe('rate limiter', () => {
  it('allows `limit` hits per window per key', () => {
    const allow = createRateLimiter(2, 1000);
    expect([allow('a', 0), allow('a', 1), allow('a', 2), allow('b', 2)]).toEqual([true, true, false, true]);
    expect(allow('a', 1000)).toBe(true);
  });

  it('derives the client key from proxy headers', () => {
    expect(clientKey(new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }))).toBe('1.2.3.4');
    expect(clientKey(new Headers())).toBe('local');
  });
});
