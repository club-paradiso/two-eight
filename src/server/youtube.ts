/**
 * Server-only helpers for the two YouTube lookups the app makes:
 *
 * - oEmbed (no key): the public, official endpoint that returns a video's title and
 *   channel so a pasted link can be named automatically.
 * - Data API v3 search (needs YOUTUBE_API_KEY): only enabled when the owner configures
 *   a key. The key never reaches the browser; requests go through our route handler.
 *
 * Neither call touches the video stream.
 */

const VIDEO_ID = /^[\w-]{11}$/;

export type FetchLike = (input: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface OEmbedInfo {
  title: string;
  channel: string | null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export async function fetchOEmbed(videoId: string, fetchImpl: FetchLike, timeoutMs = 4000): Promise<OEmbedInfo | null> {
  if (!VIDEO_ID.test(videoId)) return null;
  const target = `https://www.youtube.com/watch?v=${videoId}`;
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(target)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, unknown>;
    const title = text(body.title, 300);
    if (!title) return null;
    return { title, channel: text(body.author_name, 200) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface SearchResult {
  videoId: string;
  title: string;
  channel: string;
  publishedAt: string | null;
  thumbnail: string;
}

export type SearchFailure = 'quota' | 'bad-key' | 'upstream' | 'timeout';

export class YouTubeSearchError extends Error {
  constructor(readonly code: SearchFailure) {
    super(code);
    this.name = 'YouTubeSearchError';
  }
}

/** Search results' titles arrive HTML-escaped. */
export function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function parseSearchResponse(body: unknown): SearchResult[] {
  if (!body || typeof body !== 'object') return [];
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const out: SearchResult[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const id = (item as { id?: { videoId?: unknown } }).id?.videoId;
    const snippet = (item as { snippet?: Record<string, unknown> }).snippet;
    if (typeof id !== 'string' || !VIDEO_ID.test(id) || !snippet) continue;
    const title = text(snippet.title, 300);
    if (!title) continue;
    out.push({
      videoId: id,
      title: decodeEntities(title),
      channel: decodeEntities(text(snippet.channelTitle, 200) ?? ''),
      publishedAt: text(snippet.publishedAt, 40),
      // Always the static thumbnail host, whatever the response says (it is the only image host the CSP allows).
      thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    });
  }
  return out;
}

export async function searchYouTube(query: string, apiKey: string, fetchImpl: FetchLike, timeoutMs = 6000): Promise<SearchResult[]> {
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    safeSearch: 'moderate',
    maxResults: '12',
    q: query,
    key: apiKey,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, { signal: controller.signal });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const reason = JSON.stringify(body ?? '');
      if (response.status === 403 && /quota/i.test(reason)) throw new YouTubeSearchError('quota');
      if (response.status === 400 || response.status === 403) throw new YouTubeSearchError('bad-key');
      throw new YouTubeSearchError('upstream');
    }
    return parseSearchResponse(body);
  } catch (error) {
    if (error instanceof YouTubeSearchError) throw error;
    if (controller.signal.aborted) throw new YouTubeSearchError('timeout');
    throw new YouTubeSearchError('upstream');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fixed-window limiter per client key. In-memory, so it is per server instance — enough to
 * stop a page from burning the owner's API quota by accident, not a defence against abuse.
 */
export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key: string, nowMs: number = Date.now()): boolean => {
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= nowMs) {
      if (hits.size > 5000) hits.clear();
      hits.set(key, { count: 1, resetAt: nowMs + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

export function clientKey(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('x-real-ip') || 'local';
}
