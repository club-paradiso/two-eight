import { clientKey, createRateLimiter, searchYouTube, YouTubeSearchError } from '@/server/youtube';

const limiter = createRateLimiter(30, 60_000);

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * GET /api/youtube/search            → { configured }
 * GET /api/youtube/search?q=<query>  → { results } (only when YOUTUBE_API_KEY is set)
 */
export async function GET(request: Request) {
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  const query = new URL(request.url).searchParams.get('q')?.trim() ?? '';
  if (!query) return json({ configured: Boolean(apiKey) });
  if (!apiKey) return json({ configured: false, error: 'not-configured' }, 501);
  if (query.length > 200) return json({ error: 'bad-query' }, 400);
  if (!limiter(clientKey(request.headers))) return json({ error: 'rate-limited' }, 429);
  try {
    const results = await searchYouTube(query, apiKey, fetch);
    return json({ configured: true, results });
  } catch (error) {
    const code = error instanceof YouTubeSearchError ? error.code : 'upstream';
    return json({ configured: true, error: code }, code === 'quota' ? 503 : 502);
  }
}
