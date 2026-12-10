/**
 * YouTube URL handling. Only recognises youtube.com / youtu.be hosts and the
 * documented URL shapes; anything else is rejected rather than guessed at.
 */

const ID = /^[\w-]{11}$/;

const HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
]);

export interface ParsedYouTube {
  videoId: string;
  /** Start offset from `t=` / `start=`, seconds. */
  startSec?: number;
}

export type YouTubeParseError = 'empty' | 'not-a-url' | 'not-youtube' | 'no-video-id' | 'playlist-only';

export type YouTubeParseResult = { ok: true; value: ParsedYouTube } | { ok: false; error: YouTubeParseError };

/** "1h2m3s", "90", "1:30" → seconds. */
export function parseStartParam(raw: string | null): number | undefined {
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw);
  const hms = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    return Number(hms[1] ?? 0) * 3600 + Number(hms[2] ?? 0) * 60 + Number(hms[3] ?? 0);
  }
  const clock = /^(?:(\d+):)?(\d+):([0-5]\d)$/.exec(raw);
  if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  return undefined;
}

export function parseYouTubeUrl(input: string): YouTubeParseResult {
  const text = input.trim();
  if (!text) return { ok: false, error: 'empty' };
  // A bare 11-character id is accepted as a convenience.
  if (ID.test(text)) return { ok: true, value: { videoId: text } };
  if (text.length > 2048) return { ok: false, error: 'not-a-url' };

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, error: 'not-a-url' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'not-a-url' };
  const host = url.hostname.toLowerCase();
  if (!HOSTS.has(host)) return { ok: false, error: 'not-youtube' };

  let videoId: string | null = null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be') {
    videoId = segments[0] ?? null;
  } else if (segments[0] === 'watch') {
    videoId = url.searchParams.get('v');
  } else if (segments[0] && ['embed', 'shorts', 'live', 'v'].includes(segments[0])) {
    videoId = segments[1] ?? null;
  }
  // `/embed/videoseries?list=…` is the official playlist embed; "videoseries" merely looks like an 11-char id.
  if (segments[0] === 'embed' && videoId === 'videoseries') videoId = null;

  if (!videoId || !ID.test(videoId)) {
    if (url.searchParams.has('list') || segments[0] === 'playlist') return { ok: false, error: 'playlist-only' };
    return { ok: false, error: 'no-video-id' };
  }
  const startSec = parseStartParam(url.searchParams.get('t') ?? url.searchParams.get('start'));
  return { ok: true, value: { videoId, startSec } };
}

export function youTubeWatchUrl(videoId: string, startSec?: number): string {
  const t = startSec && startSec > 0 ? `&t=${Math.floor(startSec)}s` : '';
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${t}`;
}

/** Static thumbnail host; no API key or request to youtube.com needed. */
export function youTubeThumbnail(videoId: string, quality: 'mq' | 'hq' = 'hq'): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/${quality}default.jpg`;
}

export type SearchPreset = 'dance-practice' | 'mirrored' | 'slow' | 'tutorial' | 'member-focus';

const PRESET_TERMS: Record<SearchPreset, string> = {
  'dance-practice': 'dance practice',
  mirrored: 'dance practice mirrored',
  slow: 'dance mirrored slow',
  tutorial: 'dance tutorial',
  'member-focus': 'fancam',
};

/** Builds the search phrase used both for the API and for the "open on YouTube" fallback link. */
export function buildSearchQuery(parts: { artist?: string; song?: string; member?: string; free?: string }, preset?: SearchPreset): string {
  const words = [parts.artist, parts.song, preset === 'member-focus' ? parts.member : undefined, parts.free]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  if (preset) words.push(PRESET_TERMS[preset]);
  // Drop a high surrogate left dangling by the cut: a lone surrogate makes encodeURIComponent throw.
  return words.join(' ').replace(/\s+/g, ' ').trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
}

/** The official results page — the no-API-key fallback. */
export function youTubeSearchPageUrl(query: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}
